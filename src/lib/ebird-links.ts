/**
 * eBird's own account-recovery pages (Cornell sign-in), linked beside the
 * eBird username and password fields (td-bc09b9). The service parameter
 * brings the person back to eBird after recovering.
 */
const SERVICE = encodeURIComponent("https://ebird.org/login/cas?portal=ebird");
export const EBIRD_FORGOT_USERNAME_URL = `https://secure.birds.cornell.edu/identity/account/forgotUsername?service=${SERVICE}`;
export const EBIRD_FORGOT_PASSWORD_URL = `https://secure.birds.cornell.edu/identity/account/forgotPassword?service=${SERVICE}`;
