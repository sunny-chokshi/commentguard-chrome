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
  const key = `${allowCloud}|${cloudModel}`;
  if (!s.models[key]) {
    s.models[key] = getGenerativeModel(s.ai, {
      // Private by default: on-device only. Cloud fallback only after the user opts in.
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
 * {text, source: 'on_device'|'in_cloud', ms}.
 */
export function makeReviewer({ allowCloud, cloudModel }) {
  const model = getModel(allowCloud, cloudModel);
  return async (prompt) => {
    if (!allowCloud) {
      // Privacy guard. firebase/ai only builds its on-device adapter when the Prompt API exists; if
      // it does not, the SDK sends every request to the cloud regardless of mode. In on-device-only
      // mode we must therefore check before calling, so code never leaves the machine.
      const avail = await onDeviceAvailability();
      if (avail === 'no-api' || avail === 'unavailable') {
        throw new OnDeviceUnavailableError(avail === 'no-api'
          ? "Chrome's on-device model (Prompt API) is not available in this browser."
          : 'Gemini Nano is unavailable on this device.');
      }
    }
    const t0 = performance.now();
    const result = await model.generateContent(prompt);
    const ms = Math.round(performance.now() - t0);
    const source = result.response.inferenceSource || (allowCloud ? 'unknown' : InferenceSource.ON_DEVICE);
    if (!allowCloud && source !== InferenceSource.ON_DEVICE) {
      throw new OnDeviceUnavailableError(`Expected on-device inference but the SDK reported "${source}". Stopped.`);
    }
    return { text: result.response.text(), source, ms };
  };
}
