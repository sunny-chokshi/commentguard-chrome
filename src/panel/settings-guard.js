// Cloud-fallback permission is captured when a review starts (runReview). Changing it while that
// review is still running would make the Settings view show a policy the running review does not
// follow, so the setting is locked until the review ends (R15b-01).

export const CLOUD_LOCKED_NOTE = 'Stop the current review before changing cloud fallback. Changes apply to subsequent reviews.';

/** True when the cloud-fallback setting may be changed: only when no review is running. */
export function canChangeCloudSetting(state) {
  return !state.run;
}

/**
 * Apply a new cloud-fallback value unless a review is running. Returns true if it was saved.
 * `save(key, value)` persists the setting.
 */
export async function setCloudFallback(state, value, save) {
  if (!canChangeCloudSetting(state)) return false;
  await save('allowCloud', !!value);
  return true;
}
