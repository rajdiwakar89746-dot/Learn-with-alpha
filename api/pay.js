// Browser-side Razorpay checkout for buttons with class="buy-now"
// Add <script src="/pay.js" defer></script> to index.html.
// Remove the old inline Buy Now click-handler first to avoid duplicate handlers.

(function () {
  function loadRazorpay() {
    if (window.Razorpay) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.onload = resolve;
      script.onerror = function () { reject(new Error('Could not load Razorpay Checkout.')); };
      document.head.appendChild(script);
    });
  }

  function showError(error) {
    var message = error && error.message ? error.message : 'Payment could not be started.';
    window.alert(message);
  }

  document.addEventListener('click', async function (event) {
    var button = event.target.closest('.buy-now');
    if (!button) return;

    event.preventDefault();
    if (button.dataset.busy === '1') return;

    var course = button.dataset.course;
    if (!course) {
      showError(new Error('Course name is missing on this Buy Now button.'));
      return;
    }

    var originalText = button.textContent;
    button.dataset.busy = '1';
    button.disabled = true;
    button.textContent = 'Please wait...';

    function reset() {
      button.dataset.busy = '0';
      button.disabled = false;
      button.textContent = originalText;
    }

    try {
      await loadRazorpay();

      var orderResponse = await fetch('/api/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ course: course })
      });

      var order = await orderResponse.json();
      if (!orderResponse.ok) throw new Error(order.error || 'Could not create payment order.');

      var checkout = new window.Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: 'Learn With Alpha',
        description: course,
        order_id: order.orderId,
        theme: { color: '#b6ff3b' },
        handler: async function (payment) {
          try {
            var verifyResponse = await fetch('/api/verify-payment', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
              body: JSON.stringify(payment)
            });
            var result = await verifyResponse.json();
            if (!verifyResponse.ok || !result.verified) {
              throw new Error(result.error || 'Payment verification failed.');
            }
            window.alert('Payment verified successfully. The academy will contact you with course access details.');
          } catch (error) {
            showError(error);
          } finally {
            reset();
          }
        },
        modal: { ondismiss: reset }
      });

      checkout.on('payment.failed', function (response) {
        var description = response && response.error && response.error.description;
        showError(new Error(description || 'Payment was not completed.'));
        reset();
      });

      checkout.open();
    } catch (error) {
      console.error('Buy Now error:', error);
      showError(error);
      reset();
    }
  });
})();
