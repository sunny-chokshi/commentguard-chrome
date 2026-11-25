// Firebase AI Logic hybrid inference (Gemini Nano on-device, optional cloud fallback),
// App Check (debug provider for development builds) and Remote Config.
//
// API references (checked 2026-11-25 against firebase@13.4.0 and the official docs):
//   https://firebase.google.com/docs/ai-logic/hybrid-on-device-inference
//   https://firebase.google.com/docs/ai-logic/hybrid/web/configuration-options
//   https://firebase.google.com/docs/app-check/web/debug-provider

import { initializeApp } from 'firebase/app';
import { initializeAppCheck, CustomProvider } from 'firebase/app-check';
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode, InferenceSource } from 'firebase/ai';
import { getRemoteConfig, fetchAndActivate, getValue, getAll } from 'firebase/remote-config';
import userConfig from 'cg-firebase-config';
import { PROMPT_VERSION } from '../core/verdict.js';

export { InferenceSource };

const ON_DEVICE_OPTIONS = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};

export const REMOTE_DEFAULTS = {
  prompt_version: PROMPT_VERSION,
  extra_rules: '[]',
  max_function_chars: 6000,
  cloud_model: 'gemini-3.5-flash-lite',
  notice: '',
};

export class OnDeviceUnavailableError extends Error {
  constructor(message) { super(message); this.name = 'OnDeviceUnavailableError'; this.fatal = true; }
}

export function isConfigured(cfg = userConfig) {
  const f = cfg?.firebase || {};
  return Boolean(f.apiKey && f.appId && f.projectId && !/^YOUR_|REPLACE/.test(f.apiKey + f.appId + f.projectId));
}

let state = null;

/**
 * Initialize Firebase once: app, App Check, AI, Remote Config.
 * Returns a status object the UI shows; never throws for a missing config.
 */
export function initFirebase() {
  if (state) return state;
  if (!isConfigured()) {
    state = { configured: false, reason: 'Firebase is not configured. Copy firebase.config.example.js to firebase.config.js, fill it in and rebuild.' };
    return state;
  }
  const app = initializeApp(userConfig.firebase);

  // App Check. A Chrome extension page has no reCAPTCHA site (the CSP forbids remote scripts and the
  // origin is chrome-extension://), so this build uses the App Check debug provider: a debug token
  // registered in the Firebase console. The CustomProvider below is only reached if debug mode is
  // off; it fails closed rather than inventing a token. A production attestation backend for
  // extensions is listed as future work in the README.
  let appCheckMode = 'off';
  if (userConfig.appCheck?.debug !== false) {
    const token = (userConfig.appCheck?.debugToken || '').trim();
    // true = let the SDK generate a token and print it to this page's console (register it once)
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = token || true;
    appCheckMode = token ? 'debug token from config' : 'debug token generated on this machine (see console)';
  }
  const appCheck = initializeAppCheck(app, {
    provider: new CustomProvider({
      getToken: () => Promise.reject(new Error('No production App Check provider for this build. Register a debug token.')),
    }),
    isTokenAutoRefreshEnabled: true,
  });

  const ai = getAI(app, { backend: new GoogleAIBackend() });

  const remoteConfig = getRemoteConfig(app);
  remoteConfig.settings.minimumFetchIntervalMillis = 60 * 60 * 1000;
  remoteConfig.settings.fetchTimeoutMillis = 8000;
  remoteConfig.defaultConfig = REMOTE_DEFAULTS;

  state = { configured: true, app, appCheck, appCheckMode, ai, remoteConfig, projectId: userConfig.firebase.projectId, models: {} };
  return state;
}

/** Fetch and activate Remote Config; falls back to in-app defaults on any error. */
export async function loadRemoteConfig() {
  const s = initFirebase();
  if (!s.configured) return { source: 'defaults', values: { ...REMOTE_DEFAULTS }, error: s.reason };
  let error = null;
  let fetched = false;
  try {
    fetched = await fetchAndActivate(s.remoteConfig);
  } catch (e) {
    error = e?.message || String(e);
  }
  const all = getAll(s.remoteConfig);
  const values = {};
  for (const k of Object.keys(REMOTE_DEFAULTS)) {
    const v = all[k] || getValue(s.remoteConfig, k);
    values[k] = typeof REMOTE_DEFAULTS[k] === 'number' ? v.asNumber() : v.asString();
  }
  const sources = Object.keys(REMOTE_DEFAULTS).map((k) => getValue(s.remoteConfig, k).getSource());
  return {
    source: sources.includes('remote') ? 'remote' : 'defaults',
    fetched, error, values,
    fetchedAt: s.remoteConfig.fetchTimeMillis > 0 ? s.remoteConfig.fetchTimeMillis : null,
  };
}

/** Chrome's Prompt API availability for our options: 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'no-api'. */
export async function onDeviceAvailability() {
  if (typeof self.LanguageModel === 'undefined') return 'no-api';
  try {
    return await self.LanguageModel.availability(ON_DEVICE_OPTIONS);
  } catch (e) {
    return 'unavailable';
  }
}

function getModel(allowCloud, cloudModel) {
  const s = initFirebase();
  if (!s.configured) throw new Error(s.reason);
  // firebase/ai decides at construction time whether to attach its on-device adapter: a model
  // built while the Prompt API was missing sends every request to the cloud. The key therefore
  // records whether the Prompt API existed, so such a model is never reused once it appears (R15b-01).
  const hasPromptApi = typeof self.LanguageModel !== 'undefined';
  // Fail closed (R15c): never build a local-only model without the Prompt API, e.g. if the API
  // disappears between the asynchronous availability check and this point.
  if (!allowCloud && !hasPromptApi) {
    throw new OnDeviceUnavailableError('The Chrome Prompt API is unavailable. '
      + 'Local-only inference has been blocked.');
  }
  const key = `${allowCloud}|${cloudModel}|${hasPromptApi ? 'api' : 'no-api'}`;
  if (!s.models[key]) {
    s.models[key] = getGenerativeModel(s.ai, {
      // On-device by default: ONLY_ON_DEVICE. Cloud fallback only after the user opts in.
      mode: allowCloud ? InferenceMode.PREFER_ON_DEVICE : InferenceMode.ONLY_ON_DEVICE,
      onDeviceParams: { createOptions: ON_DEVICE_OPTIONS },
      inCloudParams: { model: cloudModel || REMOTE_DEFAULTS.cloud_model, generationConfig: { temperature: 0, maxOutputTokens: 128 } },
    });
  }
  return s.models[key];
}

/**
 * Download / prepare Gemini Nano. Must be called from a user gesture (button click).
 * onProgress receives 0..1.
 */
export async function prepareOnDeviceModel({ allowCloud, cloudModel, onProgress }) {
  const model = getModel(allowCloud, cloudModel);
  await model.initializeDeviceModel((v) => onProgress?.(v));
}

/**
 * Create a review function bound to the current settings. Each call returns
 * {text, source, ms}. `source` is exactly what the SDK reported in
 * `response.inferenceSource` ('on_device' | 'in_cloud'), or 'unknown' if it reported nothing; it
 * is never filled in by this code, so an "On-device" label can only come from the SDK.
 *
 * Local-only policy (allowCloud false), fail closed:
 *  - the review is allowed only when Chrome reports the on-device model as exactly 'available';
 *    'downloadable', 'downloading', 'unavailable', a missing Prompt API or any other value stops
 *    the review before the prompt is handed to the SDK. Downloading or preparing the model is a
 *    separate, explicit user action (prepareOnDeviceModel, "Download Gemini Nano" button).
 *  - any answer whose reported source is not ON_DEVICE (including a missing source) is rejected.
 *
 * `model` is a test seam: tests may inject a stand-in for the SDK model. The extension never
 * passes it.
 */
export function makeReviewer({ allowCloud, cloudModel, model: injectedModel } = {}) {
  // Hybrid mode resolves the model now (configuration errors surface immediately). Local-only mode
  // resolves it per call, after the availability check, so it always matches the current Prompt
  // API state rather than the state when the review started (R15b-01).
  const hybridModel = allowCloud ? (injectedModel || getModel(allowCloud, cloudModel)) : null;
  return async (prompt) => {
    if (!allowCloud) {
      // Privacy guard. firebase/ai only builds its on-device adapter when the Prompt API exists; if
      // it does not, the SDK sends every request to the cloud regardless of mode. In on-device-only
      // mode we therefore check before calling and refuse unless the local model is ready.
      const avail = await onDeviceAvailability();
      if (avail !== 'available') {
        throw new OnDeviceUnavailableError(`On-device inference is not ready (${avail}). `
          + 'Prepare Gemini Nano before reviewing source code.');
      }
    }
    const model = hybridModel || injectedModel || getModel(allowCloud, cloudModel);
    const t0 = performance.now();
    const result = await model.generateContent(prompt);
    const ms = Math.round(performance.now() - t0);
    const source = result.response.inferenceSource ?? 'unknown';
    if (!allowCloud && source !== InferenceSource.ON_DEVICE) {
      throw new OnDeviceUnavailableError(`On-device inference could not be verified: ${source}.`);
    }
    return { text: result.response.text(), source, ms };
  };
}
