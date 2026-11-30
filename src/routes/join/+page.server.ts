import type { Actions } from './$types';
import { checkAction, joinAction, signoutAction } from '$server/account-link-pages';

// td-4acf1a: make your own account through a group link. Public; the link's
// token arrives only in these POST bodies.
export const actions: Actions = {
	check: (event) => checkAction(event, 'join'),
	signout: (event) => signoutAction(event),
	join: (event) => joinAction(event)
};
