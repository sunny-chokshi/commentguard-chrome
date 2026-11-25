// Copy this file to firebase.config.js (gitignored) and fill it in. See SETUP.md.
// The Firebase web config is not a secret (it identifies the project), but the App Check debug
// token IS a secret: never commit firebase.config.js and never publish a build that contains a token.
export default {
  firebase: {
    apiKey: 'YOUR_API_KEY',
    authDomain: 'YOUR_PROJECT_ID.firebaseapp.com',
    projectId: 'YOUR_PROJECT_ID',
    storageBucket: 'YOUR_PROJECT_ID.firebasestorage.app',
    messagingSenderId: 'YOUR_SENDER_ID',
    appId: 'YOUR_APP_ID',
  },
  appCheck: {
    // Debug provider (a Chrome extension cannot use reCAPTCHA). Leave debugToken empty to let the
    // SDK generate one and print it in the side panel's DevTools console; register it in the
    // Firebase console (App Check > Apps > Manage debug tokens), then paste it here to reuse it.
    debug: true,
    debugToken: '',
  },
};
