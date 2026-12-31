/**
 * Pure decisions for the "new version available" banner (no DOM).
 *
 * A new service worker never reloads the app on its own: reloading while a sheet
 * is open or a form is half typed would throw away what the user entered. Instead
 * the page keeps its state and offers a non-blocking reload button; the reload
 * runs only when the user taps it.
 */

export const UPDATE_AVAILABLE_TEXT = 'Versi baru tersedia';
export const UPDATE_RELOAD_LABEL = 'Muat ulang';

/**
 * Tracks the update offer for one page session.
 *
 * @param {object} [options]
 * @param {boolean} [options.hadController] a service worker already controlled the
 *   page at boot, so a controllerchange means a *new* version (the very first
 *   install is not an update and must not show the banner).
 * @param {() => void} [options.reload] runs only when the user confirms the reload.
 */
export function createUpdateFlow({ hadController = false, reload = () => {} } = {}) {
  let offered = false;
  let reloading = false;

  return {
    /**
     * Handle one service worker `controllerchange`. Never reloads by itself.
     * @returns {boolean} true when the banner should be shown
     */
    offerOnControllerChange() {
      if (!hadController || reloading || offered) return false;
      offered = true;
      return true;
    },

    /**
     * Explicit user choice from the banner button.
     * @returns {boolean} true when the reload was started by this call
     */
    confirmReload() {
      if (!offered || reloading) return false;
      reloading = true;
      reload();
      return true;
    },

    /** True once the banner was offered in this session. */
    get offered() {
      return offered;
    },

    /** True once the user confirmed the reload. */
    get reloading() {
      return reloading;
    },
  };
}
