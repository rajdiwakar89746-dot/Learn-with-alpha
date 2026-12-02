const Razorpay = require('razorpay');

const COURSES = {
  'Market Foundations': 999,
  'Technical Analysis': 1999,
  'Index Trading': 2499,
  'Risk & Trading Psychology': 1499
};

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const { course } = req.body || {};
    const price = COURSES[course];
    if (!price) {
      return res.status(400).json({ error: 'Invalid course' });
    }
    const rzp = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET
    });
    const order = await rzp.orders.create({
      amount: price * 100,
      currency: 'INR',
      receipt: 'lwa_' + Date.now(),
      notes: { course }
    });
    res.status(200).json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID
    });
  } catch (e) {
    res.status(500).json({ error: 'Could not create order' });
  }
};
