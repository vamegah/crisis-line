// CrisisLine browser call page (decision 0018). Gets a short-lived token with the judge
// passcode, then places one call with the Twilio Voice JavaScript SDK (global `Twilio.Device`
// from /call/twilio.min.js). The passcode and the token are kept in memory only.
/* global Twilio */
'use strict';
(function () {
  var byId = function (id) { return document.getElementById(id); };
  var device;
  var call;

  function status(text) { byId('status').textContent = text; }
  function show(inCall) {
    byId('start').hidden = inCall;
    byId('incall').hidden = !inCall;
    byId('mute').textContent = 'Mute';
  }

  async function getToken(passcode) {
    var res = await fetch('/call/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ passcode: passcode }),
    });
    if (res.status === 401) throw new Error('That passcode is not right.');
    if (res.status === 429) throw new Error('Too many tries. Wait a minute and try again.');
    if (!res.ok) throw new Error('Browser calling is not available right now.');
    var body = await res.json();
    return body.token;
  }

  function cleanUp(message) {
    if (device) device.destroy();
    device = undefined;
    call = undefined;
    show(false);
    byId('call').disabled = false;
    status(message);
  }

  byId('call').addEventListener('click', async function () {
    var passcode = byId('passcode').value;
    if (!passcode) { status('Enter the judge passcode first.'); return; }
    byId('call').disabled = true;
    status('Connecting...');
    try {
      var token = await getToken(passcode);
      device = new Twilio.Device(token, { codecPreferences: ['opus', 'pcmu'] });
      device.on('error', function () { status('Connection problem. Try again.'); });
      call = await device.connect();
      call.on('accept', function () { show(true); status('Connected. Listen to the notice, then answer.'); });
      call.on('disconnect', function () { cleanUp('Call ended.'); });
      call.on('cancel', function () { cleanUp('Call ended.'); });
      call.on('error', function () { status('Call problem. You can hang up and call again.'); });
    } catch (err) {
      cleanUp(err instanceof Error ? err.message : 'Could not start the call.');
    }
  });

  byId('hangup').addEventListener('click', function () {
    if (call) call.disconnect();
    else cleanUp('Call ended.');
  });

  byId('mute').addEventListener('click', function () {
    if (!call) return;
    var muted = !call.isMuted();
    call.mute(muted);
    byId('mute').textContent = muted ? 'Unmute' : 'Mute';
  });

  byId('keypad').addEventListener('click', function (event) {
    var digit = event.target && event.target.getAttribute && event.target.getAttribute('data-digit');
    if (call && digit) call.sendDigits(digit);
  });
})();
