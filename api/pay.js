(function () {
  var s = document.createElement('script');
  s.src = 'https://checkout.razorpay.com/v1/checkout.js';
  document.head.appendChild(s);

  document.addEventListener('click', async function (e) {
    var button = e.target.closest('.buy-demo');
    if (!button) return;
    e.stopImmediatePropagation();
    e.preventDefault();

    var course = button.dataset.demoCourse;
    var original = button.textContent;
    button.disabled = true;
    button.textContent = 'Please wait...';
    try {
      var r = await fetch('/api/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ course: course })
      });
      var o = await r.json();
      if (!r.ok) throw new Error(o.error || 'Order failed');

      var rzp = new Razorpay({
        key: o.keyId,
        amount: o.amount,
        currency: o.currency,
        name: 'Learn With Alpha',
        description: course,
        order_id: o.orderId,
        theme: { color: '#b6ff3b' },
        handler: async function (resp) {
          var v = await fetch('/api/verify-payment', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(resp)
          });
          var vr = await v.json();
          if (vr.verified) {
            alert('Payment successful! The academy will contact you with access details.');
          } else {
            alert('Payment could not be verified. Please contact the academy.');
          }
        }
      });
      rzp.open();
    } catch (err) {
      alert('Could not start payment. Please try again.');
    } finally {
      button.disabled = false;
      button.textContent = original;
    }
  }, true);
})();
