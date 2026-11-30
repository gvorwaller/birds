<script lang="ts">
	import '../app.css';
	import { afterNavigate, onNavigate } from '$app/navigation';
	import { browser } from '$app/environment';
	import { navigating, page } from '$app/stores';
	import { tick, untrack } from 'svelte';
	import NavProgress from '$components/NavProgress.svelte';
	import { fixedBarOffsets, opensKeyboard } from '$lib/bottom-nav';
	import { jobsPoll } from '$lib/job-poll.svelte';
	import { jobPresentationText } from '$lib/job-presentation';
	import { isFieldGuideActive } from '$lib/field-guide-nav';
	import type { LayoutData } from './$types';
	import { DEFAULT_THEME, themeDefinition } from '$lib/themes';
	import { navigationAfterNavigate } from '$lib/navigation-context.svelte';
	import { reportPageUse } from '$lib/usage-report';
	import { navWatch } from '$lib/nav-watch';
	import { externalRegionHref } from '$lib/external-reports';

	let { data, children }: { data: LayoutData; children: import('svelte').Snippet } = $props();

	let menuOpen = $state(false);
	let menuOpener: HTMLElement | null = null;
	let drawer = $state<HTMLElement | null>(null);
	let topNav = $state<HTMLElement | null>(null);
	let appMain = $state<HTMLElement | null>(null);
	let bottomNav = $state<HTMLElement | null>(null);
	let previousBodyOverflow: string | null = null;
	const drawerId = 'navigation-drawer';
	let isViewer = $derived(data.user?.role === 'viewer');
	// td-4acf1a: the account-link pages carry their link only in memory, so
	// they draw no app chrome even when signed in — one tap on Home or More
	// would lose the link.
	let chrome = $derived(!!data.user && !/^\/(join|invite)\/?$/.test($page.url.pathname));
	$effect(() => {
		const id = data.user?.theme ?? DEFAULT_THEME;
		const theme = themeDefinition(id);
		document.documentElement.dataset.theme = id;
		document.documentElement.style.colorScheme = theme.scheme;
		// Preserve unrelated root properties, notably mobile viewport correction.
		for (const [key, value] of Object.entries(theme.colors)) {
			document.documentElement.style.setProperty(`--${key}`, value);
		}
		document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.colors.bg);
	});

	// Background-load tracking (td-ca32f0): one app-level poller, started once
	// per session, resumes across reloads/bfcache restores. When jobs are
	// active anywhere in the app a slim chip links to the /forecast/data hub.
	$effect(() => {
		if (data.user) jobsPoll.start();
	});
	// Drains an owed page refresh (job finished while navigating/off-forecast
	// and the poller has since gone quiet) on forecast arrival — td-671082.
	// Stuck pages (td-1cb094): the browser times each navigation (start →
	// ready to draw → finished) and reports the slow, unfinished and frozen
	// ones to Admin → Metrics, including a hang that ended with the app being
	// killed. The start comes from the `navigating` store, not beforeNavigate,
	// which SvelteKit skips while another navigation is still loading.
	const watch = browser ? navWatch(__GIT_SHA__) : null;
	if (watch) {
		$effect(() => navigating.subscribe((navigation) => navigation && watch.begin(navigation)));
		onNavigate((navigation) => watch.dataReady(navigation));
	}
	$effect(() => watch?.setUser(data.user?.id ?? null));
	afterNavigate((navigation) => {
		watch?.shown(navigation, $page.route.id, $page.url.pathname);
		queueMicrotask(() => navigationAfterNavigate(data.user?.id, navigation.type));
		if (data.user) jobsPoll.onNavigated();
		// Account usage (td-c8e6a3): a page shown without an error counts.
		reportPageUse(data.user?.id, $page.route.id, $page.status, $page.error != null);
	});
	// External-source loads (td-eec7db) join the chip beside eBird jobs; they
	// share its presentation states and fields.
	const chipJobs = $derived([...jobsPoll.active, ...jobsPoll.externalActive]);
	const activeJob = $derived.by(() => {
		const visible = chipJobs.filter((j) =>
			['running', 'queued', 'retry-scheduled', 'cancelling', 'waiting-worker'].includes(j.presentation?.state ?? '')
		);
		return visible.find((j) => j.presentation?.state === 'running') ??
			visible.find((j) => j.presentation?.state === 'queued') ??
			visible.find((j) => j.presentation?.state === 'retry-scheduled') ??
			visible[0] ?? null;
	});
	const jobChipText = $derived.by(() => {
		if (!activeJob) return '';
		const activeCount = chipJobs.filter((j) =>
			['running', 'queued', 'retry-scheduled', 'cancelling', 'waiting-worker'].includes(j.presentation?.state ?? '')
		).length;
		const quietCount = quietJobs.length;
		const extra = activeCount > 1 ? ` (+${activeCount - 1} more active)` : quietCount > 0 ? ` (+${quietCount} other background)` : '';
		const p = activeJob.progress;
		if (activeJob.presentation?.state === 'running' && (p.unitsTotal ?? 0) > 0) {
			// Tier-1 (td-97b22e): the API always shipped startedAt; "running
			// 4 min" tells you whether to wait or walk away.
			const mins = activeJob.startedAt
				? Math.floor((Date.now() - new Date(activeJob.startedAt).getTime()) / 60_000)
				: 0;
			const dur = mins >= 1 ? ` · running ${mins} min` : '';
			return `${jobPresentationText(activeJob.presentation, p)}${dur} — ${activeJob.displayName}${extra}`;
		}
		return `${jobPresentationText(activeJob.presentation, p)} — ${activeJob.displayName}${extra}`;
	});
	// An external load's progress lives on its region's row in Hotspots &
	// data's "Reports from other sources" card (td-eec7db Phase 3).
	const jobChipHref = $derived(
		activeJob && 'sourceId' in activeJob ? externalRegionHref(activeJob.regionCode) : '/forecast/data#background-work'
	);
	const quietJobs = $derived(
		chipJobs.filter((j) => ['paused', 'scheduled', 'waiting'].includes(j.presentation?.state ?? ''))
	);

	// Explicit collections, not a slice of one array: primary tabs render in the
	// top nav, the bottom nav and the drawer, while owner-only items appear in
	// the drawer alone. Slicing a combined list silently promoted whatever sat
	// at index 3 when an item was removed.
	const primaryItems = [
		{ href: '/', label: 'Home', ico: '🏠' },
		{ href: '/species', label: 'Field guide', ico: '📖' },
		{ href: '/forecast', label: 'Forecast', ico: '📅' },
		{ href: '/photos', label: 'Photos', ico: '📷' }
	];
	// Drawer-only destinations remain visible to every role.
	const drawerOnlyItems = [
		// The load/progress hub used to be reachable only from a link inside
		// the Forecast page's body copy — hard to find (GBV 2026-08-24). It's
		// also a Forecast subtab now.
		{ href: '/forecast/data', label: 'Hotspots & data', ico: '📊' },
		{ href: '/trips', label: 'Trips', ico: '🗺️' },
		{ href: '/life', label: 'Life list', ico: '🗺️' }
	];
	const ownerMenuItems = [
		{ href: '/alerts', label: 'Alerts', ico: '🔔' },
		{ href: '/settings', label: 'Settings', ico: '⚙️' }
	];
	const adminMenuItems = [{ href: '/admin', label: 'Admin', ico: '🔧' }];

	let drawerItems = $derived(
		isViewer
			? [...primaryItems, ...drawerOnlyItems, { href: '/settings/appearance', label: 'Appearance', ico: '⚙️' }]
			: data.user?.role === 'admin'
				? [...primaryItems, ...drawerOnlyItems, ...ownerMenuItems, ...adminMenuItems]
				: [...primaryItems, ...drawerOnlyItems, ...ownerMenuItems]
	);

	/**
	 * Home opts out of hover preloading (td-d561a8 §7).
	 *
	 * `app.html` sets `preload-data="hover"` for the whole app, and a preload of
	 * a STREAMED route starts its deferred server work immediately — a discarded
	 * preload does not abort it. So once Home streams its per-species fan-out, a
	 * hover that never becomes a click would still spend 27 eBird calls. "tap"
	 * (mousedown/touchstart) keeps the head start on real presses; a cancelled
	 * press still costs one load, which the cachedFetch single-flight coalesces
	 * with the real one.
	 *
	 * Applied via this helper rather than inline so every nav that renders
	 * `primaryItems` gets it from one place — see nav-preload.test.ts, which
	 * fails if a new Home link appears without it.
	 */
	function preloadFor(href: string): 'tap' | undefined {
		return href === '/' ? 'tap' : undefined;
	}

	function isActive(href: string, path: string): boolean {
		if (href === '/') return path === '/';
		if (href === '/species') return isFieldGuideActive(path);
		// The hub is its own drawer entry, so Forecast shouldn't also light up
		// there — but it still owns /forecast/species.
		if (href === '/forecast') return path.startsWith('/forecast') && !path.startsWith('/forecast/data');
		return path.startsWith(href);
	}

	function drawerFocusables(): HTMLElement[] {
		if (!drawer) return [];
		return Array.from(
			drawer.querySelectorAll<HTMLElement>(
				'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]'
			)
		).filter((element) => {
			const tabindex = element.getAttribute('tabindex');
			const style = getComputedStyle(element);
			const disabled = 'disabled' in element && Boolean((element as HTMLButtonElement).disabled);
			return (
				tabindex !== '-1' &&
				!disabled &&
				!element.hidden &&
				style.visibility !== 'hidden' &&
				element.getClientRects().length > 0
			);
		});
	}

	function focusDrawer(first = true) {
		const focusables = drawerFocusables();
		const target = first ? focusables[0] : focusables.at(-1);
		target?.focus();
	}

	async function openMenu(event: MouseEvent) {
		menuOpener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
		menuOpen = true;
		await tick();
		focusDrawer();
	}

	async function closeMenu(restoreFocus = true) {
		menuOpen = false;
		await tick();
		if (restoreFocus && menuOpener?.isConnected) menuOpener.focus();
		menuOpener = null;
	}

	function selectDrawerDestination() {
		// Navigation owns destination focus. Restoring the old opener here can
		// race the route change and leave focus on a hidden stale control.
		void closeMenu(false);
	}

	$effect(() => {
		if (!menuOpen) return;
		const inertShell = [topNav, appMain, bottomNav].filter(
			(element): element is HTMLElement => element !== null
		);
		inertShell.forEach((element) => (element.inert = true));
		previousBodyOverflow ??= document.body.style.overflow;
		document.body.style.overflow = 'hidden';

		function onKeydown(event: KeyboardEvent) {
			if (event.key === 'Escape') {
				event.preventDefault();
				void closeMenu();
				return;
			}
			if (event.key !== 'Tab') return;
			const focusables = drawerFocusables();
			if (focusables.length === 0) return;
			const first = focusables[0];
			const last = focusables.at(-1)!;
			if (event.shiftKey && document.activeElement === first) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && document.activeElement === last) {
				event.preventDefault();
				first.focus();
			}
		}

		function containFocus(event: FocusEvent) {
			if (menuOpen && drawer && event.target instanceof Node && !drawer.contains(event.target)) {
				focusDrawer();
			}
		}

		document.addEventListener('keydown', onKeydown);
		document.addEventListener('focusin', containFocus);
		return () => {
			document.removeEventListener('keydown', onKeydown);
			document.removeEventListener('focusin', containFocus);
			inertShell.forEach((element) => (element.inert = false));
			if (previousBodyOverflow !== null) {
				document.body.style.overflow = previousBodyOverflow;
				previousBodyOverflow = null;
			}
		};
	});

	/**
	 * iOS 26 installed apps can keep the layout viewport (which fixed bars are
	 * drawn against) apart from the visual viewport (what is on screen) after
	 * the keyboard closes: both bars float up the screen, the bottom one
	 * mid-page, until the app restarts (WebKit bugs 297779, 301857). Once the
	 * keyboard has closed and the viewport has stopped moving, move each bar
	 * onto its screen edge. While a text field has the keyboard up the bottom
	 * bar is hidden, as the keys cover it anyway. Ordinary Safari keeps its
	 * native browser-toolbar positioning.
	 */
	function pinFixedBars(node: HTMLElement) {
		const viewport = window.visualViewport;
		const iosNavigator = navigator as Navigator & { standalone?: boolean };
		const standalone =
			iosNavigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
		if (!viewport || !standalone) return;
		const vv = viewport;
		// The keyboard animates closed after focus leaves, and some affected
		// WebKit builds omit the final viewport event: wait for the viewport to
		// be quiet for SETTLE_QUIET_MS, but never longer than SETTLE_MAX_MS.
		const SETTLE_QUIET_MS = 350;
		const SETTLE_MAX_MS = 1000;
		let frame = 0;
		let settleTimer: ReturnType<typeof setTimeout> | undefined;
		let settleDeadline = 0;
		let settling = false;
		let wasEditing = false;

		function waitForQuiet() {
			if (settleTimer) clearTimeout(settleTimer);
			const left = settleDeadline - performance.now();
			settleTimer = setTimeout(
				() => {
					settling = false;
					place();
				},
				Math.max(0, Math.min(SETTLE_QUIET_MS, left))
			);
		}

		function place() {
			// Read focus here rather than tracking focus events: a field removed
			// by a navigation takes the keyboard away without a focusout.
			const editing = opensKeyboard(document.activeElement);
			if (wasEditing && !editing) {
				settling = true;
				settleDeadline = performance.now() + SETTLE_MAX_MS;
				waitForQuiet();
			}
			wasEditing = editing;
			const held = editing || settling;
			const offsets = held
				? { top: 0, bottom: 0 }
				: fixedBarOffsets({
						layoutHeight: window.innerHeight,
						visualOffsetTop: vv.offsetTop,
						visualHeight: vv.height,
						scale: vv.scale
					});
			node.style.visibility = held ? 'hidden' : '';
			node.style.transform = offsets.bottom ? `translateY(${offsets.bottom}px)` : '';
			if (topNav) topNav.style.transform = offsets.top ? `translateY(${offsets.top}px)` : '';
		}

		function onViewportChange() {
			if (settling) waitForQuiet();
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(place);
		}

		vv.addEventListener('resize', onViewportChange, { passive: true });
		vv.addEventListener('scroll', onViewportChange, { passive: true });
		window.addEventListener('resize', onViewportChange, { passive: true });
		window.addEventListener('scroll', onViewportChange, { passive: true });
		window.addEventListener('orientationchange', onViewportChange, { passive: true });
		window.addEventListener('pageshow', onViewportChange);
		document.addEventListener('focusin', onViewportChange);
		document.addEventListener('focusout', onViewportChange);
		place();

		return {
			destroy() {
				cancelAnimationFrame(frame);
				if (settleTimer) clearTimeout(settleTimer);
				vv.removeEventListener('resize', onViewportChange);
				vv.removeEventListener('scroll', onViewportChange);
				window.removeEventListener('resize', onViewportChange);
				window.removeEventListener('scroll', onViewportChange);
				window.removeEventListener('orientationchange', onViewportChange);
				window.removeEventListener('pageshow', onViewportChange);
				document.removeEventListener('focusin', onViewportChange);
				document.removeEventListener('focusout', onViewportChange);
				node.style.visibility = '';
				node.style.transform = '';
				if (topNav) topNav.style.transform = '';
			}
		};
	}

	// Close the drawer whenever the route changes.
	$effect(() => {
		$page.url.pathname;
		untrack(() => {
			if (menuOpen) void closeMenu(false);
		});
	});
</script>

<NavProgress />

{#if chrome}
	<nav class="top-nav" bind:this={topNav}>
		<button
			class="hamburger"
			aria-label="Open menu"
			aria-expanded={menuOpen}
			aria-controls={drawerId}
			onclick={openMenu}
		>
			<span></span><span></span><span></span>
		</button>
		<a class="brand" href="/" data-sveltekit-preload-data="tap"><span>🪶</span> birds</a>
		<div class="links">
			{#each primaryItems as item (item.href)}
				<a
					href={item.href}
					data-sveltekit-preload-data={preloadFor(item.href)}
					class:active={isActive(item.href, $page.url.pathname)}>{item.label}</a
				>
			{/each}
		</div>
		<div class="spacer"></div>
		{#if isViewer}
			<span class="ro-tag">👀 Read-only</span>
			<a class="settings" href="/settings/appearance">⚙ Appearance</a>
		{:else}
			<a class="settings" href="/settings" class:active={$page.url.pathname.startsWith('/settings')}
				>⚙ Settings</a
			>
		{/if}
	</nav>

	<!-- Hamburger drawer (all sizes) -->
	{#if menuOpen}
		<button class="scrim" aria-label="Close menu" onclick={() => void closeMenu()}></button>
		<div bind:this={drawer} id={drawerId} class="drawer" role="dialog" aria-modal="true" aria-label="Navigation">
			<div class="drawer-head">
				<span class="brand"><span>🪶</span> birds</span>
				<button class="close" aria-label="Close menu" onclick={() => void closeMenu()}>✕</button>
			</div>
			<nav class="drawer-links">
				{#each drawerItems as item (item.href)}
					<a
						href={item.href}
						data-sveltekit-preload-data={preloadFor(item.href)}
						class:active={isActive(item.href, $page.url.pathname)}
						onclick={selectDrawerDestination}
					>
						<span class="ico">{item.ico}</span>{item.label}
					</a>
				{/each}
				<!-- Reference-only Help link — drawer only (all roles), not a primary tab. -->
				<a
					href="/help"
					class:active={isActive('/help', $page.url.pathname)}
					onclick={selectDrawerDestination}
				>
					<span class="ico">❓</span>Help
				</a>
				<!-- Reference-only About link — drawer only (all roles), below Help -->
				<a
					href="/about"
					class:active={isActive('/about', $page.url.pathname)}
					onclick={selectDrawerDestination}
				>
					<span class="ico">ℹ️</span>About
				</a>
			</nav>
			<div class="drawer-foot">
				<div class="who">Signed in as {data.user?.display_name}{isViewer ? ' · read-only' : ''}</div>
				<form method="POST" action="/login?/logout">
					<button type="submit" class="signout">Sign out</button>
				</form>
			</div>
		</div>
	{/if}
{/if}

<main bind:this={appMain} class:with-nav={chrome}>
	{#if isViewer && chrome}
		<div class="ro-banner">👀 Read-only family view — exploring Gaylon's birds.</div>
	{/if}
	{#if chrome && activeJob && !$page.url.pathname.startsWith('/forecast')}
		<a class="job-chip" href={jobChipHref}>⏳ {jobChipText}</a>
	{:else if chrome && quietJobs.length > 0 && !$page.url.pathname.startsWith('/forecast')}
		<a class="job-chip quiet-job" href="/forecast/data#background-work">Background work is paused or scheduled ({quietJobs.length})</a>
	{/if}
	{@render children()}
</main>

{#if chrome}
	<nav class="bottom-nav" bind:this={bottomNav} use:pinFixedBars>
		{#each primaryItems as item (item.href)}
			<a
				href={item.href}
				data-sveltekit-preload-data={preloadFor(item.href)}
				class:active={isActive(item.href, $page.url.pathname)}
			>
				<span class="ico">{item.ico}</span>{item.label}
			</a>
		{/each}
		<button class="more-btn" aria-label="More" aria-expanded={menuOpen} aria-controls={drawerId} onclick={openMenu}>
			<span class="ico">☰</span>More
		</button>
	</nav>
{/if}

<style>
	.top-nav {
		position: fixed;
		top: 0;
		left: 0;
		right: 0;
		z-index: 1000;
		height: var(--nav-h);
		background: var(--nav-bg);
		backdrop-filter: blur(12px);
		-webkit-backdrop-filter: blur(12px);
		border-bottom: 1px solid var(--border);
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 0 12px;
	}
	.hamburger {
		display: inline-flex;
		flex-direction: column;
		justify-content: center;
		gap: 4px;
		width: 48px;
		height: 48px;
		padding: 10px;
		background: none;
		border: none;
		border-radius: 8px;
	}
	.hamburger span {
		display: block;
		height: 2px;
		width: 100%;
		background: var(--text);
		border-radius: 2px;
	}
	.hamburger:hover {
		background: var(--bg);
	}
	.brand {
		font-weight: 700;
		color: var(--text);
		text-decoration: none;
		margin-right: 8px;
		font-size: 1rem;
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.links {
		display: none;
	}
	.links a,
	.settings {
		padding: 10px 16px;
		min-height: 48px;
		display: inline-flex;
		align-items: center;
		text-decoration: none;
		color: var(--muted);
		font-size: 0.83rem;
		font-weight: 600;
		letter-spacing: 0.03em;
		text-transform: uppercase;
		border-radius: 6px;
	}
	.links a:hover,
	.settings:hover {
		color: var(--text);
		background: var(--bg);
	}
	.links a.active,
	.settings.active {
		color: var(--accent);
		background: var(--accent-soft);
	}
	.spacer {
		flex: 1;
	}
	.settings {
		display: none;
	}
	.ro-tag {
		font-size: 0.72rem;
		font-weight: 700;
		letter-spacing: 0.03em;
		text-transform: uppercase;
		color: var(--accent);
		background: var(--accent-soft);
		padding: 6px 12px;
		border-radius: 6px;
	}
	.ro-banner {
		background: var(--accent-soft);
		color: var(--accent);
		text-align: center;
		font-size: 0.83rem;
		font-weight: 600;
		padding: 6px 12px;
	}
	.job-chip {
		display: flex;
		align-items: center;
		justify-content: center;
		min-height: 48px;
		padding: 8px 16px;
		background: var(--accent-soft);
		color: var(--accent);
		font-size: 0.85rem;
		font-weight: 600;
		text-decoration: none;
	}
	.job-chip:hover {
		text-decoration: underline;
	}

	/* Drawer */
	.scrim {
		position: fixed;
		inset: 0;
		z-index: 1100;
		background: rgba(33, 37, 41, 0.5);
		border: none;
	}
	.drawer {
		position: fixed;
		top: 0;
		left: 0;
		bottom: 0;
		z-index: 1101;
		width: 80%;
		max-width: 300px;
		background: var(--card);
		border-right: 1px solid var(--border);
		display: flex;
		flex-direction: column;
		padding-bottom: env(safe-area-inset-bottom);
		box-shadow: 2px 0 16px rgba(0, 0, 0, 0.15);
		/* Phone landscape is only ~390px tall, which is shorter than the nav
		   links plus the account footer — without this the Sign out button sits
		   below the viewport with no way to reach it. */
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	.drawer-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		height: var(--nav-h);
		flex-shrink: 0;
		padding: 0 12px 0 16px;
		border-bottom: 1px solid var(--border);
	}
	.close {
		width: 48px;
		height: 48px;
		background: none;
		border: none;
		font-size: 1.2rem;
		color: var(--muted);
		border-radius: 8px;
	}
	.close:hover {
		background: var(--bg);
	}
	.drawer-links {
		display: flex;
		flex-direction: column;
		padding: 8px;
		gap: 2px;
	}
	.drawer-links a {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 14px 12px;
		min-height: 48px;
		border-radius: 8px;
		text-decoration: none;
		color: var(--text);
		font-weight: 600;
	}
	.drawer-links a .ico {
		font-size: 1.2rem;
	}
	.drawer-links a:hover {
		background: var(--bg);
	}
	.drawer-links a.active {
		background: var(--accent-soft);
		color: var(--accent);
	}
	.drawer-foot {
		margin-top: auto;
		padding: 16px;
		border-top: 1px solid var(--border);
	}
	.who {
		color: var(--muted);
		font-size: 0.83rem;
		margin-bottom: 10px;
	}
	.signout {
		width: 100%;
		min-height: 48px;
		border-radius: 8px;
		border: 1px solid var(--danger-border);
		background: var(--card);
		color: var(--danger);
		font-weight: 600;
	}
	.signout:hover {
		background: var(--danger-soft);
	}

	main.with-nav {
		padding-top: var(--nav-h);
		padding-bottom: calc(var(--bottomnav-h) + env(safe-area-inset-bottom) + 16px);
	}

	/* Bottom nav (phone): primary 4 + More (opens drawer) */
	.bottom-nav {
		position: fixed;
		bottom: 0;
		left: 0;
		right: 0;
		z-index: 1000;
		background: var(--nav-bg);
		border-top: 1px solid var(--border);
		display: flex;
		padding-bottom: env(safe-area-inset-bottom);
		/* Keep the fixed element out of a promoted transform layer: WebKit can
		   scroll that layer independently and paint it at a stale viewport edge. */
	}
	.bottom-nav a,
	.more-btn {
		flex: 1;
		min-height: var(--bottomnav-h);
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 2px;
		text-decoration: none;
		color: var(--muted);
		font-size: 0.72rem;
		font-weight: 600;
		background: none;
		border: none;
	}
	.bottom-nav a .ico,
	.more-btn .ico {
		font-size: 1.3rem;
		line-height: 1;
	}
	.bottom-nav a.active {
		color: var(--accent);
	}

	@media (min-width: 640px) {
		.bottom-nav {
			display: none;
		}
		.links {
			display: flex;
			gap: 4px;
		}
		.settings {
			display: inline-flex;
		}
		main.with-nav {
			padding-bottom: 24px;
		}
	}
</style>
