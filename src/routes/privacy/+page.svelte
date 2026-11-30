<script lang="ts">
	// td-4acf1a: public, readable signed out. What Birds stores, who sees it,
	// who runs it, and how to leave. Plain text; theme tokens only.
	import { page } from '$app/stores';
	let signedIn = $derived(!!$page.data.user);
</script>

<svelte:head>
	<title>Privacy — birds</title>
</svelte:head>

<div class="page">
	<header class="page-head">
		<h1>Privacy</h1>
		<p class="sub">What Birds keeps about you, and who can see it.</p>
	</header>

	<section class="card">
		<h2>Who runs Birds</h2>
		<p>
			Birds is a personal, non-commercial project run by Gaylon Vorwaller. Accounts are by
			invitation. There are no ads and no third-party tracking; Birds sets one sign-in cookie.
		</p>
	</section>

	<section class="card">
		<h2>What's stored</h2>
		<ul>
			<li>Your account: username, display name, password (stored only as a one-way hash), and an email address if you give one.</li>
			<li>
				Your eBird API key, and — only if you choose it — your eBird sign-in, both encrypted.
				The sign-in is used only to sync your life list; uploading eBird's CSV works instead.
				Syncing through the eBird sign-in can stop working when eBird changes its site; the
				CSV upload always works.
			</li>
			<li>Your life list, home area, trips, and alert settings, with the devices you turn notifications on for.</li>
			<li>The species pages you've viewed, if you turn that on.</li>
			<li>
				Performance diagnostics: how long pages take and where a page got stuck. Trip
				field-sheet links are removed from these.
			</li>
		</ul>
	</section>

	<section class="card">
		<h2>Who sees what</h2>
		<ul>
			<li>Only you: your eBird key and sign-in, and your home area.</li>
			<li>
				Your trips: you, any family-viewer account linked to you, and anyone you give a trip's
				field-sheet link to.
			</li>
			<li>
				Every signed-in Birds member: your life list, only if you turn on sharing in Settings
				(species, dates, places, map pins and checklist links).
			</li>
			<li>
				Every signed-in Birds member: recent background tasks, such as life-list syncs or
				hotspot refreshes, appear in the shared Jobs list with your display name — none of your
				private data.
			</li>
		</ul>
	</section>

	<section class="card">
		<h2>Deleting your account</h2>
		<p>
			In Settings → Account → Delete my account. Your account and everything stored with it are
			deleted at once. Admin and family-viewer accounts: ask Gaylon, the person who invited you.
		</p>
	</section>

	<section class="card">
		<h2>Other services</h2>
		<p>
			Bird reports come from eBird, under the
			<a href="https://www.birds.cornell.edu/home/ebird-api-terms-of-use/" target="_blank" rel="noreferrer noopener">eBird API terms of use</a>
			and the
			<a href="https://www.birds.cornell.edu/home/privacy/" target="_blank" rel="noreferrer noopener">Cornell Lab privacy policy</a>.
			Maps are Google Maps, under the
			<a href="https://maps.google.com/help/terms_maps/" target="_blank" rel="noreferrer noopener">Google Maps terms</a>
			and the
			<a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer noopener">Google privacy policy</a>.
		</p>
	</section>

	{#if !signedIn}
		<a class="back" href="/login">Back to sign in</a>
	{/if}
</div>

<style>
	.page {
		max-width: 760px;
		margin: 0 auto;
		padding: 16px;
	}
	.page-head {
		margin: 4px 0 16px;
	}
	h1 {
		font-size: 1.4rem;
	}
	.sub {
		color: var(--muted);
		font-size: 0.89rem;
		margin-top: 4px;
	}
	.card {
		background: var(--card);
		border: 1px solid var(--border);
		border-radius: 8px;
		padding: 16px;
		margin-bottom: 12px;
	}
	.card h2 {
		font-size: 1.05rem;
		margin-bottom: 10px;
	}
	ul {
		margin: 0;
		padding-left: 1.2rem;
	}
	li + li {
		margin-top: 8px;
	}
	a {
		color: var(--accent);
	}
	.back {
		display: flex;
		align-items: center;
		min-height: 48px;
	}
</style>
