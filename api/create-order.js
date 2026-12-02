
const Razorpay = require('razorpay');

const COURSES = {
  'Market Foundations': 999,
  'Technical Analysis': 1999,
  'Index Trading': 2499,
  'Risk & Trading Psychology': 1499
};

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({
      error: 'Method not allowed'
    });
  }

  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  if (!keyId || !keySecret) {
    return res.status(500).json({
      error: 'Razorpay API keys are missing in Vercel.'
    });
  }

  try {
    const { course } = req.body || {};
    const price = COURSES[course];

    if (!price) {
      return res.status(400).json({
        error: 'Invalid course: ' + course
      });
    }

    const razorpay = new Razorpay({
      key_id: keyId,
      key_secret: keySecret
    });

    const order = await razorpay.orders.create({
      amount: price * 100,
      currency: 'INR',
      receipt: 'lwa_' + Date.now(),
      notes: { course }
    });

    return res.status(200).json({
      keyId: keyId,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency
    });

  } catch (error) {
    console.error('Razorpay Error:', error.message);

    return res.status(500).json({
      error: error.message || 'Order creation failed'
    });
  }
};
