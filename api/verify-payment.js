const crypto = require('crypto');

module.exports = async function verifyPayment(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!secret) {
    console.error('Razorpay verification configuration missing.');
    return res.status(500).json({ verified: false, error: 'Payment verification is not configured.' });
  }

  try {
    const body = req.body || {};
    const orderId = body.razorpay_order_id;
    const paymentId = body.razorpay_payment_id;
    const signature = body.razorpay_signature;

    if (
      typeof orderId !== 'string' || !orderId ||
      typeof paymentId !== 'string' || !paymentId ||
      typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)
    ) {
      return res.status(400).json({ verified: false, error: 'Payment details are incomplete.' });
    }

    const expected = crypto
      .createHmac('sha256', secret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    const expectedBuffer = Buffer.from(expected, 'hex');
    const receivedBuffer = Buffer.from(signature, 'hex');

    const verified =
      expectedBuffer.length === receivedBuffer.length &&
      crypto.timingSafeEqual(expectedBuffer, receivedBuffer);

    if (!verified) {
      return res.status(400).json({ verified: false, error: 'Payment signature could not be verified.' });
    }

    return res.status(200).json({ verified: true });
  } catch (error) {
    console.error('Payment verification failed:', error && error.message ? error.message : error);
    return res.status(500).json({ verified: false, error: 'Could not verify payment.' });
  }
};
