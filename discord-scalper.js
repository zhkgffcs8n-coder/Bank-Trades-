(() => {
  const deliveryTimeout = 14000;
  let queue = Promise.resolve();

  async function postCall(call) {
    const deadline = call.at + deliveryTimeout;
    while (Date.now() < deadline) {
      let delay = 300;
      try {
        const remaining = deadline - Date.now();
        const response = await fetch('/.netlify/functions/discord-scalper', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(call),
          signal: AbortSignal.timeout(Math.max(1, Math.min(remaining, 6000))),
          keepalive: true,
        });
        if (!response.ok && response.status < 500) return;
        if (response.ok) {
          const { status, retryAfterMs } = await response.json();
          if (status === 'RATE_LIMITED') delay = Math.max(delay, retryAfterMs);
          else if (status !== 'PENDING' && status !== 'SENDING') return;
        }
      } catch {
        // A repeat request checks the server's delivery receipt.
      }
      if (Date.now() + delay >= deadline) return;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }

  window.addEventListener('banktrades:scalper-voice', ({ detail }) => {
    if (detail?.asset !== 'BTC') return;
    const call = { ...detail, at: Date.now() };
    queue = queue.then(() => postCall(call)).catch(() => {});
  });
})();
