require('dotenv').config();
const path = require('path');
const express = require('express');
const axios = require('axios');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const {
  PORT = 3000,
  MPESA_CONSUMER_KEY,
  MPESA_CONSUMER_SECRET,
  MPESA_SHORTCODE,
  MPESA_PASSKEY,
  MPESA_CALLBACK_URL
} = process.env;

const SANDBOX_BASE_URL = 'https://sandbox.safaricom.co.ke';

function formatKenyanPhone(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (digits.startsWith('254') && digits.length === 12) {
    return digits;
  }
  if (digits.startsWith('0') && digits.length === 10) {
    return '254' + digits.slice(1);
  }
  if ((digits.startsWith('7') || digits.startsWith('1')) && digits.length === 9) {
    return '254' + digits;
  }
  return null;
}

function getTimestamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return (
    now.getFullYear() +
    pad(now.getMonth() + 1) +
    pad(now.getDate()) +
    pad(now.getHours()) +
    pad(now.getMinutes()) +
    pad(now.getSeconds())
  );
}

function buildPassword(shortcode, passkey, timestamp) {
  return Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');
}

async function getAccessToken() {
  const auth = Buffer.from(`${MPESA_CONSUMER_KEY}:${MPESA_CONSUMER_SECRET}`).toString('base64');
  const response = await axios.get(
    `${SANDBOX_BASE_URL}/oauth/v1/generate?grant_type=client_credentials`,
    {
      headers: {
        Authorization: `Basic ${auth}`
      }
    }
  );
  return response.data.access_token;
}

app.post('/api/mpesa/stkpush', async (req, res) => {
  try {
    const { phone, amount, accountReference, transactionDesc } = req.body;
    const formattedPhone = formatKenyanPhone(phone);
    const numericAmount = Math.round(Number(amount));

    if (!formattedPhone) {
      return res.status(400).json({
        success: false,
        message: 'Enter a valid Safaricom phone number (e.g. 0712345678 or 254712345678).'
      });
    }

    if (!Number.isFinite(numericAmount) || numericAmount < 1) {
      return res.status(400).json({
        success: false,
        message: 'Enter a valid payment amount of at least 1 KES.'
      });
    }

    const token = await getAccessToken();
    const timestamp = getTimestamp();
    const password = buildPassword(MPESA_SHORTCODE, MPESA_PASSKEY, timestamp);

    const payload = {
      BusinessShortCode: MPESA_SHORTCODE,
      Password: password,
      Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline',
      Amount: numericAmount,
      PartyA: formattedPhone,
      PartyB: MPESA_SHORTCODE,
      PhoneNumber: formattedPhone,
      CallBackURL: MPESA_CALLBACK_URL,
      AccountReference: (accountReference || 'BIPLConnect').slice(0, 12),
      TransactionDesc: (transactionDesc || 'BIPL Connect Order').slice(0, 13)
    };

    const stkResponse = await axios.post(
      `${SANDBOX_BASE_URL}/mpesa/stkpush/v1/processrequest`,
      payload,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      }
    );

    return res.json({
      success: true,
      data: stkResponse.data
    });
  } catch (error) {
    const darajaError = error.response?.data;
    console.error('STK Push Error:', darajaError || error.message);
    return res.status(500).json({
      success: false,
      message: darajaError?.errorMessage || darajaError?.ResponseDescription || 'Failed to initiate M-Pesa STK Push.',
      details: darajaError || null
    });
  }
});

app.post('/api/mpesa/callback', (req, res) => {
  const callback = req.body?.Body?.stkCallback;
  console.log('M-Pesa Callback Received:', JSON.stringify(req.body, null, 2));

  if (callback) {
    const { MerchantRequestID, CheckoutRequestID, ResultCode, ResultDesc, CallbackMetadata } = callback;
    if (ResultCode === 0) {
      const items = CallbackMetadata?.Item || [];
      const receipt = items.find((i) => i.Name === 'MpesaReceiptNumber')?.Value;
      console.log(`Payment succeeded [${CheckoutRequestID}] Receipt: ${receipt}`);
    } else {
      console.log(`Payment not completed [${MerchantRequestID}]: ${ResultDesc}`);
    }
  }

  res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

app.listen(PORT, () => {
  console.log(`BIPL Connect server running at http://localhost:${PORT}`);
});