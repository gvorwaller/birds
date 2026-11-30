import type { Actions } from './$types';
import { checkAction, redeemAction, signoutAction } from '$server/account-link-pages';

// td-4acf1a: set your password through a personal invite or reset link.
// Public; the link's token arrives only in these POST bodies.
export const actions: Actions = {
	check: (event) => checkAction(event, 'invite'),
	signout: (event) => signoutAction(event),
	redeem: (event) => redeemAction(event)
};
