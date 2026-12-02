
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
      success: false,
      error: 'Method not allowed'
    });
  }

  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  if (!keyId || !keySecret) {
    return res.status(500).json({
      success: false,
      error: 'Razorpay API keys are missing in Vercel.'
    });
  }

  try {
    const body = req.body || {};
    const course = body.course;
    const price = COURSES[course];

    if (!price) {
      return res.status(400).json({
        success: false,
        error: 'Invalid course: ' + String(course)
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
      notes: {
        course: course
      }
    });

    return res.status(200).json({
      success: true,
      keyId: keyId,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      course: course
    });

  } catch (error) {
    const details = {
      message: error?.message || null,
      statusCode: error?.statusCode || error?.status || null,
      code: error?.code || error?.error?.code || null,
      description:
        error?.error?.description ||
        error?.description ||
        error?.response?.body?.error?.description ||
        null
    };

    console.error(
      'RAZORPAY ORDER ERROR:',
      JSON.stringify(details)
    );

    return res.status(502).json({
      success: false,
      error:
        details.description ||
        details.message ||
        'Razorpay order creation failed. Check server logs.',
      code: details.code
    });
  }
};
