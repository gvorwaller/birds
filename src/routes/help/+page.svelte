<script lang="ts">
	// Reference help — a single-open accordion. "Plan a trip" is the showcase
	// feature (it does a lot that isn't obvious), so it opens by default.
	// td-4acf1a: a hash opens its section (/help#getting-started is linked
	// from the invitation and Get started).
	import { onMount } from 'svelte';
	let open = $state('plan');

	function toggle(id: string) {
		open = open === id ? '' : id;
	}
	onMount(() => {
		const id = location.hash.slice(1);
		if (id && document.getElementById(`help-${id}`)) {
			open = id;
			requestAnimationFrame(() => document.getElementById(`help-${id}`)?.scrollIntoView());
		}
	});
</script>

<svelte:head>
	<title>Help — birds</title>
</svelte:head>

<div class="page">
	<header class="page-head">
		<h1>Help</h1>
		<p class="sub">
			A quick reference for getting around. Tap a section to expand it.
		</p>
	</header>

	<div class="sections">
		<!-- td-4acf1a: Getting started, for new accounts. -->
		<button
			id="help-getting-started"
			class="toggle"
			class:open={open === 'getting-started'}
			aria-expanded={open === 'getting-started'}
			onclick={() => toggle('getting-started')}
		>
			<span class="ico">🌱</span>
			<span class="title">Getting started</span>
			<span class="chev">{open === 'getting-started' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'getting-started'}
			<div class="body">
				<p class="lead">
					Three steps, about five minutes. The <a href="/welcome">Get started</a> page walks through the same
					steps and shows which are done.
				</p>
				<ol>
					<li>
						<strong>eBird API key.</strong> It lets Birds show recent eBird sightings and rarities near you, and
						it's free. Open
						<a href="https://ebird.org/api/keygen" target="_blank" rel="noopener">ebird.org/api/keygen</a> and
						sign in with your eBird account. eBird asks for a project title and description: type anything
						short, such as “Personal birding planner”. It's approved at once. Copy the key and paste it into
						Get started (or Settings → eBird API key).
					</li>
					<li>
						<strong>Your life list.</strong> Either save your eBird sign-in, and Birds syncs your life list and
						keeps it current (stored encrypted; this kind of sync can stop working when eBird changes its
						site), or upload a CSV: on eBird, My eBird → Life List → <strong>Download (CSV)</strong>. eBird's
						“Download my data” sends a .zip by email instead; unzip it and upload MyEBirdData.csv from inside.
						Until your life list is in, every bird shows as one you need.
						The eBird sign-in is your eBird <em>username</em> (the one you sign in to ebird.org with), not
						your email address. Birds checks it with eBird when you save it: if eBird refuses it, nothing is
						saved and you see eBird's own message. The “Forgot your eBird username or password?” links next
						to the form open eBird's recovery pages.
					</li>
					<li>
						<strong>Home area.</strong> Settings → Home location: search a place or tap the map. Home then shows
						what's being reported around it.
					</li>
				</ol>
				<p>
					Then try <strong>Home</strong> (birds you still need, reported near you), the
					<strong>Field guide</strong> (every species in the world, with similar species side by side),
					<strong>Hotspots &amp; data</strong> (recent sightings for any hotspot), <strong>Forecast</strong>
					(where and when a species turns up) and <strong>Trips</strong>.
				</p>
				<p>
					Forgot your password? Ask Gaylon for a reset link. To change it, or to delete your account, go to
					Settings → Account. <a href="/privacy">Privacy</a> says what Birds stores and who sees it.
				</p>
			</div>
		{/if}

		<!-- Plan a trip (the showcase) -->
		<button
			class="toggle"
			class:open={open === 'plan'}
			aria-expanded={open === 'plan'}
			onclick={() => toggle('plan')}
		>
			<span class="ico">🗺️</span>
			<span class="title">Plan a trip</span>
			<span class="chev">{open === 'plan' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'plan'}
			<div class="body">
				<p class="lead">
					The trip planner is the heart of the app. Give it a place and a few
					filters and it finds nearby eBird hotspots that have <em
						>the birds you still need</em
					>, ranks them, and builds a driving route — all editable before you
					save.
				</p>
				<p>
					Automatic suggestions use only locations verified in eBird's hotspot
					reference data. Other places reported in the current eBird response stay
					visible as <strong>Reported places</strong> so you can deliberately add
					them after checking access. A hotspot membership label does not guarantee
					public access.
				</p>
				<h3>1. Pick where to search</h3>
				<ul>
					<li>
						<strong>Near</strong> — type a city, county, park, or address. If you
						leave it blank, the planner uses your saved home location (set it in
						Settings).
					</li>
					<li>
						<strong>📍 Pick on map</strong> — tap the button to open a map, then
						tap anywhere (or drag the pin) to drop your start point on an exact
						spot — handier than typing a place name. Press <strong>Plan</strong> when
						the pin is where you want it.
					</li>
				</ul>
				<h3>2. Tune the search</h3>
				<ul>
					<li><strong>Radius</strong> — how far out to look (5–25 miles).</li>
					<li>
						<strong>Window</strong> — how recently a bird had to be reported
						(last 24 hours, 7 days, 14 days, or 30 days).
					</li>
					<li><strong>Stops</strong> — how many hotspots to aim for.</li>
					<li>
						<strong>Minimum matching species/stop</strong> — only suggest a hotspot if
						it has at least this many species matching the selected Count setting.
						Raise it to be picky, lower it to see more options.
					</li>
					<li>
						<strong>Count</strong> — “My needs” (species not yet on your life
						list) or “All species”.
					</li>
					<li>
						<strong>Rare only</strong> — restrict to species flagged notable/rare
						by eBird.
					</li>
					<li>
						<strong>Add a historical stop</strong> — toss a nearby point of
						interest (a landmark or museum) into the route for a non-birding
						break.
					</li>
				</ul>
				<h3>3. Curate the route</h3>
				<ul>
					<li>
						Every place represented in the current eBird response is listed, ranked
						by how many matching species were reported there. Counts follow the Count
						setting and are a preview, not
						a complete inventory. Verified hotspots can be added normally; other
						rows use <strong>Add reported location</strong> and show their unverified
						status. <strong>Add</strong> or
						<strong>Remove</strong> any of them — there's no cap, build the trip you
						want.
					</li>
					<li>
						If hotspot verification is unavailable, no unverified location is chosen
						automatically. You can still add a reported location yourself after
						checking access.
					</li>
					<li>
						<strong>Compare hotspots</strong> checks every verified hotspot in the
						selected radius using that hotspot's own recent public reports. It shows
						progress, stale or failed results, and keeps the area-feed preview labeled
						as incomplete. Requests are paced to protect the shared eBird allowance;
						if eBird asks the app to slow down, the comparison shows the wait and
						resumes automatically when it is safe. In the planner, press
						<strong>Use compared ranking</strong> explicitly before it changes the
						suggested route.
					</li>
					<li>
						The map and the “distinct matching species across the route” summary update live
						as you curate, and the stops are ordered into an efficient route from
						your start point.
					</li>
					<li>
						Each stop shows which matching species were reported, when, and the
						hotspot's all-time species count and last report date.
						On a saved trip, “When planned” records the preview feed, window,
						location and fetch time. “Now nearby” is a separate 14-day nearby
						life-list-needs count; the two statements use different coverage and
						are not a trend. Legacy counts whose scope was never saved are labeled
						as matches with unknown scope.
					</li>
				</ul>
				<h3>4. Extras on the saved trip</h3>
				<ul>
					<li>
						<strong>Weather</strong> — a short forecast for the trip area (US
						only).
					</li>
					<li>
						<strong>Tides</strong> — located stops near a NOAA prediction
						station show high and low tide times, heights, the station name,
						and its distance from the stop. An active trip shows the next high
						and low; a future trip shows the full schedule for its first day.
						Finished trips and stops without a nearby station show no tide
						card. Heights are relative to MLLW; these are NOAA CO-OPS
						predictions, not observations, and are not for navigation.
					</li>
					<li>
						<strong>Field tips</strong> — an optional, AI-generated note per stop
						tying your target species to the season and weather. Treat it as a
						hint to verify in the field, not gospel.
					</li>
					<li>
						<strong>Save trip</strong> — give it a name and it's stored under
						Trips, where you can revisit, export, or get driving directions.
					</li>
				</ul>
			</div>
		{/if}

		<!-- Forecast -->
		<button
			class="toggle"
			class:open={open === 'forecast'}
			aria-expanded={open === 'forecast'}
			onclick={() => toggle('forecast')}
		>
			<span class="ico">📅</span>
			<span class="title">Forecast (best months &amp; places)</span>
			<span class="chev">{open === 'forecast' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'forecast'}
			<div class="body">
				<p class="lead">
					Forecast answers two planning questions from <em>prior years'</em>
					eBird checklists (roughly the last ten complete years), not just the
					last 30 days. The two tabs at the top are the two questions —
					<strong>"What can I see?"</strong> and
					<strong>"Where can I find this bird?"</strong> — and switching tabs
					keeps your month and remembers each side's last place or species.
				</p>
				<p>
					Every section on the Forecast tabs, including Hotspots &amp; data,
					folds: tap its heading to hide it or show it again. The
					<strong>On this page</strong> strip under each tab's introduction
					jumps to a section, and opens it first if you folded it. Sections
					start open each time you come to the page, except Adjusted source
					values and Failed loads on Hotspots &amp; data, which start folded.
				</p>
				<h3>What can I see? (place + month)</h3>
				<ul>
					<li>
						Pick a place — type anything ("Nome, Alaska", a park, an address),
						tap <strong>📍 Pick on map</strong>, or leave it blank to use your
						saved home — plus a month. Needed species group into
						<strong>Likely</strong> (on ≥20% of checklists),
						<strong>Possible</strong> (5–19%), and collapsed
						<strong>long shots</strong> (&lt;5%), each with its best specific
						hotspots and a "Where in the state" jump.
					</li>
					<li>
						Under the results heading, <strong>All</strong>,
						<strong>Need</strong> and <strong>Seen</strong> choose which species
						the forecast is about, the same choice as Home's list. Each shows how
						many species were reported that month in the loaded hotspots, long
						shots included. Need is where it starts. All
						marks the ones on your life list <strong>Seen</strong>. The month
						strip and the best counties follow the choice, so All shows the
						month and counties richest in birds of any kind. The choice is kept
						when you change the month, the place or the distance.
					</li>
					<li>
						When the map opens, its <strong>Choose a forecast location</strong>
						heading is brought into view. Search or tap to place a draft pin, then
						use <strong>Forecast near …</strong> to apply it. <strong>Cancel</strong>
						leaves the forecast and saved Home unchanged.
					</li>
					<li>
						Species that concentrate at one site say
						<strong>"mostly at …"</strong>; ones you'll bump into anywhere say
						<strong>"widespread"</strong>. A year strip shows which month is
						<strong>richest</strong> in the species you chose at this spot, so you can pick the
						month around the place instead of the other way round. Each month's
						box shows its number of likely species plus possible ones, with both
						counts written underneath; long shots are not counted.
					</li>
					<li>
						The forecast uses <em>every</em> loaded hotspot in range —
						loading is your choice, and a shared pool: what any user of this
						app loads, everyone benefits from. A first visit to a new area
						needs a one-time <strong>Load all remaining</strong> (or a hand-picked
						load); after that it's instant and only refreshes about once a
						year.
					</li>
					<li>
						A <strong>coverage pill</strong> under the results header always
						shows where you stand — "12 of 18 loaded · 1 outdated". The
						common path is one tap:
						<strong>Load all remaining (N)</strong> queues everything at
						once. To pick instead, tap <strong>Manage</strong>: a panel opens
						right there with a name filter, checkboxes (or
						<strong>Select all shown</strong> +
						<strong>Load selected (N)</strong>), an
						<strong>outdated — refresh</strong> group, per-row
						<strong>Load</strong> buttons, and <strong>suggested</strong> tags
						on the mix of hotspots the app would pick first.
					</li>
					<li>
						Every load runs <strong>in the background on the server</strong> —
						queue it and walk away. Navigate anywhere, reload, even close the
						tab: the load keeps going, a slim progress chip follows you around
						the app, and <strong>Hotspots &amp; data</strong> shows every queued,
						running, paused, scheduled and finished load. The status explains
						whether a worker, retry window or pause is holding it, and available
						loads keep their Cancel control. Temporary eBird hiccups retry
						automatically; only real problems (like a wrong eBird password) are
						surfaced for you to fix.
					</li>
					<li>
						Until an area is fully loaded, an amber note states exactly what
						the numbers rest on — "frequencies reflect only the N loaded of M
						hotspots in range" — so partial coverage is never mistaken for
						the full picture.
					</li>
				</ul>
				<h3>Life list</h3>
				<ul>
					<li>
						<strong>Life list</strong> (menu → 🗺️ Life list) shows every
						lifer two ways: a <strong>map</strong> of where you got each one
						(pin numbers = lifers at that spot; tap a pin for the birds,
						dates, and their eBird checklists) and a
						<strong>timeline</strong> by year with your lifer numbers —
						milestone birds (#100, #200…) are starred. State chips filter
						both views. Location data comes from your eBird life-list sync
						(Settings); locations without coordinates yet resolve a batch at
						a time on each sync, and exotic or not-countable birds are
						labeled, never hidden.
					</li>
					<li>
						When eBird splits or renames a species before this app has
						its new taxonomy, a sync can't match that bird. Instead of
						dropping it, the sync keeps your earlier entry and marks the
						sync <strong>incomplete</strong> (in Settings and on the Life
						list page) with the names it couldn't match. Once an admin has
						refreshed the taxonomy (Admin → Taxonomy), sync your life list
						again. Hybrids, slashes and “sp.” entries never match a
						species and don't count.
					</li>
					<li>
						Use the <strong>Life list</strong> picker to view lists shared by other
						signed-in Birds users. Their map, dates, locations, and checklist links
						are read-only. Switching lists applies to this page; species pages and
						Seen/Need badges still use your usual life list. Returning from a bird
						page keeps the selected list.
					</li>
					<li>
						To share yours, enable <strong>Share my life list</strong> in
						<a href="/settings#life-list-sharing">Settings → Life-list sharing</a>
						and save. Sharing starts off. Turning it off removes your list from
						other users' picker and blocks new shared-list requests. Existing family
						access remains available; family viewers cannot change the owner's
						sharing setting. There is no public life-list link.
					</li>
				</ul>
				<h3>Hotspot pages</h3>
                <p>Bird links from Field guide, Taxonomy, Viewed species, Special interest,
                Photos, Life list, Home, Nearest reports, Alerts and Forecast keep a named path
                back to the same filtered row. The saved URL includes choices such as search,
                page, place, radius and month. Multi-hop exploration across similar species and hotspots
                keeps the path; use the expandable
                <strong>Your path</strong> trail to return farther back in oldest-first order.
                Opening a page that is already on the path moves it to the end, so Back
                always leads to the page you just left. The path belongs to the browser tab
                and survives a refresh; the bottom menu starts a fresh path. In nearby reports,
                the place name opens its hotspot here; the separate eBird badge opens eBird.
                A location without usable coordinates opens a Forecast location chooser;
                it will not silently use Home or a remembered search.</p>
				<ul>
					<li>
						Tap any <strong>hotspot name</strong> — on Home's best places,
						the forecast lists, or a saved trip stop — to open its own page:
						directions and maps, a one-tap
						<strong>Load/Refresh historical data</strong> button, a
						<strong>Recent</strong> tab showing the latest report of each
						species (one row per species, linking to the eBird checklist it
						came from, with your Need/Seen badges — flagged rarities awaiting
						review are included and marked
						<strong>Unconfirmed</strong>), and a
						<strong>Monthly</strong> tab showing what's likely there each
						month. The <em>eBird ↗</em> badge still opens eBird itself.
					</li>
					<li>
						<strong>eBird map ↗</strong> — each species on a hotspot's
						<strong>Monthly</strong> tab has an <em>eBird map ↗</em> link. The app
						keeps eBird's monthly totals, not the checklists themselves, so it
						opens eBird's own map of that species around the hotspot with every
						year shown; tap a point there to see the dates and checklists. Where
						to find a bird has the same links: by the state or country at the top,
						beside each county and each hotspot, and in the heading of a county's
						hotspots.
					</li>
					<li>
						Under the name, eBird's all-time species and checklist counts give
						a sense of how heavily the place is birded.
						<strong>About this hotspot on eBird ↗</strong> opens the hotspot's
						eBird page, whose About section has birders' descriptions: how to
						bird there, plus parking, restrooms and fees. eBird doesn't share
						those descriptions with other apps, so they aren't copied here.
					</li>
				</ul>
				<h3>Where can I find this bird? (species + region)</h3>
				<ul>
					<li>
						A <strong>Country</strong> picker sits above the region select — it
						defaults to the US; type a country name to narrow the list, then
						choose it. Any of eBird's countries works. When you
						have a saved home, countries and regions are ordered nearest-first
						(the US remains pinned at the top of the country list). Species
						search is bounded to birds actually reported in the selected
						region, most frequent first — type "storm petrel" and you get the
						four Florida ones, not the world's twenty-odd.
					</li>
					<li>
						Once a species is chosen, its name opens its page in the
						<strong>Field guide</strong>; Back returns you to this forecast.
					</li>
					<li>
						You get a month-by-month chart with the best month called out —
						and a <strong>Week</strong> toggle on the chart that shows the
						full week-by-week resolution (48 bars; hatched † bars mean few
						checklists that week), with an effort strip underneath showing
						checklists per week. Migratory species whose data supports it
						also get an <strong>arrives ~… · departs ~…</strong> line — the
						same chart toggle and line appear on each species' own page.
						Plus week-level timing when the data supports it ("peaks late
						April") and the <strong>good window</strong> ("good Dec–Mar"):
						every month within 80% of the peak, since trips rarely land on the
						single best month.
						<strong>Analyze all N counties</strong> (or "regions" outside the
						US) queues one background job for the whole region (one eBird
						request per county, cached for the year) — results stream in as
						counties land, and you don't have to stay on the page.
					</li>
					<li>
						Tapping a county or region ranks its top hotspots (picked by species count +
						recent activity, expandable with "analyze 6 more") on a map — gray
						pins are candidates with no data loaded yet. Every hotspot row has
						Map, Directions, its eBird page, <strong>My needs here</strong>
						(jumps to the other tab at that spot), and
						<strong>Add to trip</strong>.
					</li>
					<li>
						<strong>Load hotspots</strong> on a county row here, or "Load every
						hotspot in …" on any hotspot page, sweeps <em>all</em> of that
						county's eBird hotspots in one background job instead of picking them
						off a few at a time. It skips whatever is already loaded, so
						re-running only fills gaps. Countries without counties sweep by region.
					</li>
				</ul>
				<h3>Reading the numbers</h3>
				<ul>
					<li>
						"34% of checklists (n=1,240)" means the species appeared on 34% of
						the 1,240 checklists submitted there in that month across the
						years — observed frequency, never a fabricated probability.
					</li>
					<li>
						A <strong>†</strong> marks small samples (fewer than 40
						checklists) — treat those numbers loosely; they never decide a
						"best month" or a ranking.
					</li>
					<li>
						<strong>Hotspots &amp; data</strong> (menu → 📊 Hotspots &amp; data,
						or the third Forecast tab) is the inventory <em>and</em> the
						load hub. The <strong>Find a country, region, county or hotspot</strong>
						section at the top (described just below) finds places by name,
						code or map point — hotspot names there (and throughout the tree)
						open their own page. Background loads show live progress with an
						<strong>Activity</strong> feed per load (which location just
						loaded, which failed and why), Cancel, and recent history; below,
						loaded data drills from geographic area to country, then from
						state/region to smaller regions and hotspots. United States contains
						all of its states; each level stays collapsed until opened. Collapsed
						geographic area, country, and state/region lines show distinct species
						totals across their loaded data, counting shared species only once.
						The Loaded data heading also shows a worldwide total, deduplicated
						across continents and including hotspots without a recorded region.
						These totals include all loaded years and seasons, not a complete range
						checklist; missing areas are not evidence of absence. A species counts
						when it was reported in a week that had checklists. The totals are kept
						up to date as each load finishes, so the page shows them at once and
						they always include everything loaded so far; Reload shows loads that
						finished while the page was open. If a place's total can't be worked
						out it says <strong>count unavailable</strong> rather than 0, and if
						the totals can't be read at all a line under the Loaded data heading
						says so.
						Next to a country, state/region, county or hotspot count where
						the Field guide can identify the same loaded place,
						<strong>see the species →</strong> opens that list in the
						<a href="/species">Field guide</a>, already set to that place and
						<strong>All</strong>. Switch to Need or Seen there, or add tags, and
						Back returns you to the same row. The Field guide finds a hotspot
						through its county, so a hotspot's list opens when its county is
						loaded too; a hotspot eBird records directly under a state or region,
						with no county (as in much of Norway, Iceland and Sweden), opens
						through that state. A hotspot page does the same from its loaded
						species count; its eBird "all-time" number comes from eBird itself,
						not from the loaded history, so its link says <strong>see loaded
						history</strong> and the two can differ. A county row describes that
						county's own export, while its Field guide list also combines loaded
						hotspots in the county, so those can differ too. Continent and
						worldwide totals have no single place to open.
						Each row
						shows its year span, species count (with any unmatched
						bar-chart rows), load date, and a Refresh; failed loads keep a
						Retry. Hotspots can belong directly to a country or region when
						eBird has no smaller subdivisions there. Where smaller subdivisions
						are known, a note identifies hotspots without that more specific
						assignment. Refresh reloads historical bird data; it does not look
						up or repair geographic assignments.
						Load new regions and analyze counties from here too — pick
						a <strong>Country</strong> above the region select to load
						anywhere eBird covers. That picker is alphabetical and only shows
						countries that do not yet have either countrywide coverage or every
						regional location resolved. A location eBird confirms has no checklist
						data—or a location quarantined after repeated unavailable responses—counts as
						resolved, so it does not leave an otherwise completed country in the picker;
						countries with coarse or no state-level
						divisions offer an <strong>Entire {'{Country}'}</strong> whole-country
						load instead (not offered for the US, whose bar-chart export would
						be disproportionate). Note: eBird's bar-chart export can't tell
						provisional or escaped-exotic records apart, so those are included
						in frequencies.
					</li>
					<li>
						<strong>Find a country, region, county or hotspot</strong> — on
						<strong>Hotspots &amp; data</strong>, type a name or code, or choose
						<strong>Choose on map</strong>, pick a place, enter a radius from 1 to
						200 miles and choose <strong>Apply location</strong>. Results show 50
						at a time with an exact total and Previous/Next links, so every match
						is reachable; zero results means nothing local matched, not that the
						place does not exist in eBird. Each result says what it is and how
						it is known: countries and first-level regions are reference
						geography; a county or equivalent is a loaded county; a
						<strong>verified eBird hotspot</strong> has eBird evidence (a loaded
						hotspot, an official hotspot list, or official hotspot information);
						and a <strong>reported location — hotspot status unverified</strong>
						is a place that appeared in a failed load without that evidence. An
						unverified location is never treated as a hotspot, a venue or a
						public-access site. Map results are only verified hotspots with
						recorded coordinates inside the circle, nearest first; the page says
						how many locally known verified hotspots have no coordinates and could
						not be measured, and lists areas represented by nearby verified
						hotspots without claiming your point lies inside them. Selecting a
						result only opens or preselects what is already on this page (a
						section, or the Load form) or opens a hotspot page, with a link back to
						your exact search; it never loads bird data, queues a job or changes
						Home. Typed search and shared map links work without JavaScript;
						picking or moving a map point needs it.
					</li>
					<li>
						For the species page's seasonal charts and recent report lookup,
						see <strong>Field guide</strong> below: “Where it is through the year,”
						“Best time of year,” and “Check nearest reports.”
					</li>
					<li>
						Loading data signs in to eBird as you, so each user needs their own
						eBird login saved in Settings. Browsing loaded data never contacts
						eBird.
					</li>
				</ul>
				<h3 id="other-sources">Reports from other sources (Norway and Sweden)</h3>
				<ul>
					<li>
						eBird has few checklists in Norway and Sweden, where birders report to
						<strong>Artsobservasjoner</strong> (Norway) and <strong>Artportalen</strong>
						(Sweden) instead. Their bird reports can be loaded one county at a time:
						<strong>Hotspots &amp; data</strong> → <strong>Reports from other
						sources</strong> → <strong>Load reports</strong>, or the <strong>Load …
						reports</strong> button on a species forecast for a county there. A load
						takes a few minutes; nothing is fetched while you browse.
					</li>
					<li>
						Loaded counties <strong>refresh on their own</strong>, weekly unless an
						admin changes it, so the latest reports keep up. A county page shows
						<strong>reports through</strong> the day its reports were read, and a
						<strong>Reload …</strong> button to read them again now. A reload
						replaces the county's reports only once it finishes; if it fails, the
						previous reports stay. The monthly counts cover complete months, so a
						new month joins them with the first refresh after it ends.
					</li>
					<li>
						Each source keeps its own window: <strong>Norway</strong> reads the last 24
						complete months, <strong>Sweden</strong> the last 12, each plus the current
						month through the day of the load. With 12 months there is one of each month, so a Swedish card shows no
						"in 2 of 2 Mays"-style count.
					</li>
					<li>
						<strong>Sweden</strong> opens county by county: only counties open for
						loading show a Load button (Stockholms län and Jönköpings län first); the
						others say loading isn't open yet. An admin opens more under
						<strong>Admin → Sources</strong>. A report whose location its reporter
						blurred counts in its county and municipality, but never as a place on
						the map or in <strong>What can I see?</strong>. Data from SLU
						Artdatabanken (Artportalen), CC0; using it means following
						<a href="https://www.slu.se/artdatabanken/rapportering-och-fynd/oppna-data-och-apier/api-villkor" target="_blank" rel="noopener">SLU Artdatabanken's rules for its information ↗</a>.
					</li>
					<li>
						These are <strong>counts of reports</strong>, not checklist
						frequencies. A report is one species at one place on one day, as
						someone sent it in. There are no complete checklists behind them, so
						"142 reports in June" can't be turned into a chance of seeing the
						bird. The share shown with the selected month ("The monthly counts
						identify 142 of the 7,890 bird reports in Nordland in June as …
						(1.8%)") only compares the species with all birds reported there.
					</li>
					<li>
						Counts follow where and how often people go birding: busy places,
						weekends and conspicuous birds get more. Some sensitive species are
						hidden by the source, so "no reports" never means a bird isn't there.
					</li>
					<li>
						A species forecast for a Norwegian or Swedish county shows a
						<strong>Reported on Artsobservasjoner</strong> or <strong>Reported on
						Artportalen</strong> card: reports per month for the whole window, the
						municipalities with the most reports in the chosen month, and the
						latest reports with who made them and a link to each sighting. A
						blurred or protected Swedish report is listed too, with its date, count
						and municipality when available, otherwise the county, but no exact
						location or sighting link. A species page lists the loaded counties
						with reports under <strong>Reported on other sources</strong>.
					</li>
					<li>
						<strong>Latest reports</strong> has a <strong>Window</strong> choice:
						the <strong>10 newest</strong> of every stored report, or the last 14,
						30, 60 or 90 days, up to 50 reports, with the total shown. The days
						are counted back from the load's "reports through" day, or, for an
						older load without one, from the UTC day it was retrieved or loaded.
						A report can appear in Latest reports even when the monthly counts
						omit it. This can happen when the source gave the species name but
						left out its rank.
					</li>
					<li>
						<strong>What can I see?</strong> near a Norwegian place adds a
						<strong>Reported on Artsobservasjoner near …</strong> card below the eBird
						results: the species you still need that were reported within your
						radius in that month, most reports first, how many of the window's
						years had one, the places they were reported at with their distance,
						and the busiest places nearby for all birds. It counts each report by
						its own location. If the county isn't loaded yet, the card offers to
						load it.
					</li>
					<li>
						<strong>Where and when to look</strong> (from a loaded county on
						Hotspots &amp; data, or <strong>Every species in … ›</strong> on the
						card) shows a whole county or one municipality. <strong>By
						month</strong> lists the species reported in the chosen month, most
						reports first, with the municipalities that have the most;
						<strong>By species</strong> lists them in taxonomic order with their
						busiest months. <strong>My needs</strong> (the default) leaves out
						species on your life list. Pick a municipality for its own months,
						the places in it with the most reports (with <strong>Add to
						trip</strong> where a place's reports agree on where it is) and its
						most active birders.
					</li>
					<li>
						Each loaded county on Hotspots &amp; data also lists its <strong>most
						active birders</strong>, ranked by days with reports. Names are public
						on Artsobservasjoner and Artportalen, and are shown here only to
						signed-in users. Data: Artsobservasjoner (Norwegian Biodiversity
						Information Centre), CC BY 4.0; Artportalen (SLU Artdatabanken), CC0.
					</li>
				</ul>
			</div>
		{/if}

		<!-- Targets -->
		<button
			class="toggle"
			class:open={open === 'targets'}
			aria-expanded={open === 'targets'}
			onclick={() => toggle('targets')}
		>
			<span class="ico">🏠</span>
			<span class="title">Home &amp; your needs</span>
			<span class="chev">{open === 'targets' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'targets'}
			<div class="body">
				<ul>
					<li>
						<strong>Home</strong> is the app's main screen. It shows species you still
						need, based on what's being reported around a place — your saved home by
						default, or anywhere you search.
					</li>
					<li>
						Every Home section starts expanded. Tap its heading to collapse or reopen it
						without losing the rest of the page.
					</li>
					<li>
						<strong>Compare hotspots</strong> keeps the latest results in this browser for
						the same signed-in account, place, radius, window, and count filters. They
						return after navigation or reload; use <strong>Refresh</strong> to run the
						comparison again.
					</li>
					<li>
						“Needs” are species not yet on your life list. The app learns your
						life list from your eBird sign-in (Settings → eBird account) or from a
						CSV you upload from eBird — not from the API key.
					</li>
					<li>
						<strong>All, Need and Seen</strong> at the top of the needs list switch
						between every species reported in the area, only your needs (the
						default), or only species already on your life list. Seen species show
						their latest report only — where and when, how far away, and its
						checklist — while needs keep their full place breakdown. The choice stays
						in the page address, works with the filter box and a focused place, and
						never contacts eBird again: all three come from the same area reports.
					</li>
					<li>
						<strong>Rare this week</strong> lists eBird's notable reports for the same
						place and window, whether or not they're on your needs list.
					</li>
					<li>
						<strong>📍 Pick on map</strong>, beside <strong>View a different area</strong>,
						opens a map. Search for a place or tap the map (drag the pin to
						fine-tune), then choose <strong>Search near …</strong>: the place box
						fills with that point's name and Home searches around that exact point
						with the current Within and Window. Type a different place afterwards
						and Home searches that place instead. Picking on the map needs
						JavaScript; typing a place does not.
					</li>
					<li>
						<strong>Within</strong> starts at your saved search radius (change the
						saved default in Settings). Home remembers your last search — the place
						or map point, Within and Window — for your sign-in, on every device, so
						the Home tab reopens it. <strong>Reset home defaults</strong> goes back to your
						saved home location and radius and keeps the Window you chose. Saving a
						new home location in Settings forgets the whole search, Window included.
						Without a saved home the button is <strong>Clear this search</strong> and
						forgets all of it. Only
						searching remembers — opening an older Home link or going Back shows that
						search without replacing the one Home reopens. Each family login remembers
						its own search.
					</li>
					<li>
						Tap any species to open its page — recent sightings around the place you
						were looking at, a map, and your photos of it (if you have a photo
						gallery configured).
					</li>
					<li>
						<strong>Two-stage loading.</strong> Both lists appear as soon as the area
						reports arrive, then fill in as eBird responds with each needed
						species' full place breakdown — the “Show all N places” lists and the
						place search. Until that lands, a <em>needs</em> row shows where its
						latest report was rather than a location or report count, because the
						feed behind it carries only that one sighting per species. Rare reports
						show their counts straight away; that feed lists every notable sighting,
						so its numbers are already complete. If place details take more than 50 seconds,
						the page keeps all area-report species and the details already received,
						and labels the result incomplete. Reload to request the remaining details.
					</li>
					<li>
						Older <code>/targets</code> links and bookmarks still work; they land on Home
						with their search intact.
					</li>
					<li>
						<strong>Map, directions, and eBird checklists.</strong> Each reported
						location provides direct links to view the spot on Google Maps
						(<code>📍 Map</code>), open turn-by-turn navigation (<code>Directions ↗</code>),
						and link directly to the observer's public eBird report (<code>checklist ↗</code>)
						whenever an eBird checklist ID was included with the observation.
					</li>
					<li>
						<strong>Your recorded sightings.</strong> Home also shows first-seen
						life-list records from the selected calendar dates inside your saved-home
						radius. These records are separate from public totals and are not a
						complete checklist history. Missing locations and undated records remain
						available through the Life list.
					</li>
				</ul>
			</div>
		{/if}

		<!-- Trips -->
		<button
			class="toggle"
			class:open={open === 'trips'}
			aria-expanded={open === 'trips'}
			onclick={() => toggle('trips')}
		>
			<span class="ico">🧭</span>
			<span class="title">Saved trips</span>
			<span class="chev">{open === 'trips' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'trips'}
			<div class="body">
				<ul>
					<li>
						<strong>Trips</strong> lists everything you've saved from the planner.
						Open one to see its stops, map, weather, and field tips.
					</li>
					<li>
						<strong>Check off stops</strong> — tick the box under a stop's number
						once you've been there. Its name is struck through and marked
						Visited, its map pin turns grey, and the Stops heading counts
						“2 / 5 visited” (the Trips list shows the same count). Tick it again
						to undo. The owner and the owner's family viewers share the
						check-offs, so either phone can tick stops; checking off is the only
						change a viewer can make to a trip.
					</li>
					<li>
						<strong>Start &amp; end point</strong> — set one, such as your hotel,
						so the map shows the real day's drive: from there, through the stops in
						order, and back, with its total time and distance. Choose it with
						<strong>Set start &amp; end point</strong> just above the trip's map: your saved home,
						one of the stops, or any place you search for or tap on the map. It is a
						copy, so later changes to that stop or your home don't move it.
						<strong>Optimize order</strong> then plans the best loop from it, however
						far it is from home. Remove it anytime. Family viewers see it but can't
						change it.
					</li>
					<li>
						<strong>Directions</strong> — a link opens the route in Google Maps
						for turn-by-turn navigation, starting from wherever your phone is. Once
						you've checked stops off, it goes only through the stops left; with a
						start &amp; end point it finishes back there. With a start &amp; end
						point, on any day that isn't one of the trip's dates (or when the trip
						has no dates), it starts there too, so while planning at home you see
						the real day's drive rather than the drive from home.
					</li>
					<li>
						<strong>Export</strong> — 🔗 Export opens a self-contained field
						sheet in a browser tab (savable, printable, dark-mode aware) with
						your per-stop needs and field tips; ⬇ .md downloads Markdown.
						Checked-off stops are marked “✓ visited” there and on a share link.
						Your exports also name the start &amp; end point; a share link never
						shows it, so it doesn't reveal where you're staying.
					</li>
					<li>
						<strong>Share text</strong> — opens the trip text in an in-app panel
						with system Share and Copy buttons. Use this on the home-screen app:
						it never navigates away, so you can't get stuck outside the app.
					</li>
					<li>
						<strong>Share link</strong> — creates a private URL anyone can open
						without logging in. They see the full field sheet with your target
						species and tips, but none of the links into your account. Revoke or
						regenerate it anytime from the trip page — the old URL stops working
						immediately.
					</li>
				</ul>
			</div>
		{/if}

		<!-- Photos -->
		<button
			class="toggle"
			class:open={open === 'photos'}
			aria-expanded={open === 'photos'}
			onclick={() => toggle('photos')}
		>
			<span class="ico">📷</span>
			<span class="title">Photos</span>
			<span class="chev">{open === 'photos' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'photos'}
			<div class="body">
				<ul>
					<li>
						If your account has a photo gallery configured, the <strong>Photos</strong>
						tab and per-species photo strips show your own bird shots, matched to
						species.
					</li>
					<li>
						Not every account has a gallery — if yours doesn't, the Photos tab
						simply won't appear, and that's expected.
					</li>
				</ul>
			</div>
		{/if}

		<!-- Settings -->
		<button
			class="toggle"
			class:open={open === 'settings'}
			aria-expanded={open === 'settings'}
			onclick={() => toggle('settings')}
		>
			<span class="ico">⚙️</span>
			<span class="title">Settings</span>
			<span class="chev">{open === 'settings' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'settings'}
			<div class="body">
				<ul>
					<li>
						<strong>Appearance</strong> — choose Light, Dark, Forest, Ocean, or
						Warm Paper in Settings → Choose your theme, then Save theme. Light
						is the default. The choice belongs to your account, follows you across
						devices on the next page load, and never changes another user's view.
						Maps retain their provider's styling; conservation badges retain their
						meaningful colors. Chart labels and intensity ramps adapt to dark mode.
					</li>
					<li>
						<strong>eBird API key</strong> — lets the app pull recent sightings and
						rarities from eBird. Get a free key from eBird and paste it here (Help →
						Getting started has the steps). Your life list comes from your eBird
						sign-in or a CSV upload, not from the key.
					</li>
					<li>
						<strong>Birds of the World</strong> — if you subscribe to Cornell's
						<a href="https://birdsoftheworld.org" target="_blank" rel="noopener">Birds of the World</a>,
						tick <em>I subscribe to Birds of the World</em> and Save. Species pages
						then show a Birds of the World ↗ link under Learn more, opening that
						bird's full account. The app stores only the tick, never a password:
						you sign in on Birds of the World with your Cornell Lab (eBird) account.
						Groups such as hybrids, forms or "duck sp." have no Birds of the World
						page, so they show no link.
					</li>
					<li>
						<strong>Home location</strong> — set it once and the planner and Home
						default to your home area when you don't specify a place.
					</li>
					<li>
						<strong>Search radius</strong> — the saved default distance Home searches
						around a place. eBird caps it at 50 km.
					</li>
					<li>
						<strong>Need alerts</strong> — phone pushes when a rare bird you
						still need is reported near home. Setup steps are in the
						<strong>Need alerts</strong> section below.
					</li>
					<li>
						Read-only family accounts cannot access private account settings.
						They can use Appearance from the menu
						to choose their own theme without accessing private settings.
					</li>
					<li>
						<strong>User admin</strong> — administrators can open the User admin
						tab in Settings to see each account's saved life-list species,
						trips, and last recorded sign-in; make group links (a bird club's members
						make their own accounts) and invite links; send reset links; and set
						passwords by hand. Nobody can make an account without a link from an
						administrator.
					</li>
					<li>
						<strong>Viewer life-list owner (admin)</strong> — in Settings → User admin,
						an administrator chooses and can later change which owner account each
						viewer displays. Seen and Need then follow that owner's life list;
						Viewed species, Special interest, appearance, and sign-in remain the
						viewer's own. Viewers cannot choose or change this relationship.
					</li>
					<li>
						<strong>Delete an account (admin)</strong> — in Settings → User admin, open
						"Delete account…" under the account and type its username to confirm. Its
						life list, trips, eBird sign-in, alerts, Viewed and Special interest lists
						go with it and cannot be restored; its queued jobs are cancelled, and jobs it
						already ran stay in the job history as "a deleted account". An administrator
						cannot delete their own account, an account a viewer displays (choose another
						owner for the viewer first), an account whose job is running, or the account
						that runs the scheduled background jobs.
					</li>
					<li>
						<strong>Account usage (admin)</strong> — the app records which days each
						account opened a page and which sections it used that day (Home, Field
						guide, Forecast, Trips and so on). That record holds only the day and the
						section, never what you searched, which birds you opened, or where. An
						administrator sees, per account,
						the last active day, days active in the last 30, whether the account came
						back on a later day (judged from pages opened, sign-ins and species pages
						viewed), and the sections used, in Admin → Users.
					</li>
				</ul>
			</div>
		{/if}

		<!-- Field guide -->
		<button
			class="toggle"
			class:open={open === 'guide'}
			aria-expanded={open === 'guide'}
			onclick={() => toggle('guide')}
		>
			<span class="ico">📖</span>
			<span class="title">Field guide</span>
			<span class="chev">{open === 'guide' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'guide'}
			<div class="body">
				<p>
					The <a href="/species">Field guide</a> (menu → 📖 Field guide) searches
					the complete current eBird species taxonomy by name or code, and can
					also find loaded Wikipedia text, field notes and tags.
					Wikipedia notes and field craft fill from loaded regions, life lists,
					photos, or an explicit first-time Load on the species page. Each
					enriched species may include article text from Wikipedia, quick facts
					(conservation status, size), and AI-written field craft: when, where,
					and how to actually find the bird.
				</p>
				<ul>
					<li>
						<strong>Search anything</strong> — use the always-visible search for a name ("godwit"), or words
						from how you'd describe a bird ("granary trees", "probes
						mudflats"). With Relevance selected, exact species and banding codes rank before names, then family matches, then description or field-note matches. Each result says which kind of match it is. A word that names birds in the place you're searching ("sparrow") also finds the rest of a family named for it (Dark-eyed Junco and the towhees are New World Sparrows), and leaves out species that only mention it, such as the American Kestrel, once called the "sparrow hawk"; <strong>Show them too</strong> above the results adds them. Open <strong>Filters and sort</strong> for place, family, tags and other filters.
					</li>
					<li>
						<strong>Filters wait for Apply</strong> — everything you change in
						<strong>Filters and sort</strong> (place, map point, Special interest,
						family, sort and tag choices) is a draft until you choose
						<strong>Apply filters</strong>; the results don't change before then. The
						panel says <em>changes not applied</em> while you have a draft, even when
						it is folded shut, and <strong>Discard changes</strong> puts back what is
						applied. The ✕ on an applied tag, <strong>Clear location only</strong>,
						<strong>Clear all search and filters</strong>, All / Need / Seen and the
						page links act straight away. The Search box at the top also acts
						straight away, using the applied filters, and drops any unapplied panel
						changes.
					</li>
					<li>
						<strong>Filter by place</strong> — open <strong>Filters and sort</strong>
						and use <strong>Place</strong>, the first section. It lists all species
						recorded in that place in the loaded eBird history, any time of year;
						pair it with All, Need or Seen. Type in each field to find a choice:
						Country, then optionally State / region, County / equivalent and
						Verified hotspot (for example "uni" → United States, "flo" → Florida,
						"sara" → Sarasota County, "myak" → Myakka River SP). Typing ignores case
						and accents and lists the best matches first; a hotspot also matches its
						eBird L-code, and a long list offers <strong>Show next</strong> to keep
						going. Each list offers every loaded choice beneath your previous one.
						Changing a higher Place choice clears the deeper choices right away, but
						the results don't change until you choose Apply filters. Place combines with
						your search text and every selected tag, or works on its own. It
						includes birds reported in any month of the displayed historical
						years. A country, state or county uses the loaded regional, county
						and hotspot data recorded beneath it. A hotspot uses only that exact
						eBird hotspot's own loaded data, so it is narrower than its county.
						eBird records some hotspots directly under a state or region with no
						county; with no county chosen, Verified hotspot lists those for the
						chosen state, and choosing a county switches it to that county's
						hotspots.
						This is recorded presence, not a complete range checklist or a
						prediction for today. The page says how many loaded sources and which
						years it used, and whether a whole-area source is loaded; when only
						parts are loaded, places without loaded data are not covered. A
						place with no loaded data shows a coverage message, which does not
						mean there are no birds. Choose Anywhere, or
						<strong>Clear location only</strong>, to remove the location and keep
						your search, family, tags, sort and other options. Filters remain in
						the URL and survive opening a species and returning to the results.
					</li>
					<li>
						<strong>Sightings on eBird's map</strong> — with a place chosen, each
						species has a <strong>Sightings on eBird's map ↗</strong> link. The app
						keeps eBird's monthly totals for a place, not the individual
						checklists, so this opens eBird's own map of that species there with
						every year shown; tap a point on eBird's map to see its sightings and
						checklists. A hotspot opens on the area around it, a state or country
						on its whole area, a searched place on its search circle, and a county
						on the area its hotspots cover. There is no link when the app can't
						show the place itself: a hotspot whose location it doesn't know, a
						county with no hotspots it knows of, or a place that crosses the
						180° line, where eBird's map would open on most of the globe.
					</li>
					<li>
						<strong>Filter by map and radius</strong> — under Place, choose
						<strong>Choose on map</strong>, search for a place or tap the map, type a
						radius from 1 to 200 miles and choose <strong>Use this point</strong>, then
						<strong>Apply filters</strong>. A map point replaces a country, state,
						county or hotspot choice, and the reverse. Cancel closes the map without
						changing anything. The Field Guide
						then uses only loaded eBird hotspots that have recorded coordinates
						inside that circle. State and county summaries are not counted by their
						centre, and the part of the map you can see never limits the result.
						No radius is chosen for you, and moving the pin changes nothing until
						you apply it. The page states how many loaded hotspots were used and how
						many loaded hotspots had no recorded coordinates and could not be
						checked. If none fall inside the circle, coverage is unavailable, not
						zero birds; <a href="/forecast/data">Hotspots &amp; data</a> can load
						more history. Picking or moving a map point needs JavaScript; the
						Country to Hotspot lists, and a shared map link, work without it.
						Choosing a location here does not change your saved Home location and
						does not fetch anything from eBird.
					</li>
					<li>
						<strong>All, Need and Seen</strong> — the three links under the Field Guide
						tabs choose which species the list shows, without changing your search, tags,
						family, sort, Special-interest filter or location. <strong>All</strong> is
						every matching species. <strong>Need</strong> is those matches that are not
						on your life list, and <strong>Seen</strong> is those that are, so Need plus
						Seen always equals All for the same filters and place. The selected item is
						marked and each count names it, for example “Showing 1–100 of 439 Need
						species”. Following All, Need or Seen on the blank page browses the whole
						current taxonomy; links made before these controls existed still show All.
						Seen and Need follow the life list the page displays: a family viewer sees
						the owner's list, and their own Viewed and Special-interest markers stay
						their own. Species retired from the taxonomy are never added to Seen. The
						choice is only how the list is shown — it never changes your life list, loads
						data or contacts eBird — and it is kept when you search, filter, page, clear a
						location or open a bird and return. Choose All to leave Need or Seen. An empty
						Need or Seen result means no matching species are in that group; for a place
						without loaded history the coverage message still says that is not evidence
						that there are no birds there.
					</li>
					<li>
						<strong>Result photos</strong> — reference thumbnails help you scan the
						birds, with creator, source, and license credits below each pictured
						result. A missing or unavailable photo is labeled; it never removes
						a bird from the results.
					</li>
					<li>
						<strong>Or filter by tags</strong> — open a dimension (Habitat,
						Foraging, Tide, Time of day, Movement, Finding) and tap chips.
						Multiple chips must ALL match, so
						<em>habitat: mudflat</em> + <em>Tide: low</em> answers "which
						shorebirds should I look for on a falling tide?" Tap a selected
						chip (or its ✕ in the Active filters row) to remove it.
					</li>
					<li>
						<strong>Tide tags</strong> are the shorebird special: a tidal
						species can carry one — the stage when it's most findable — and
						its field craft explains why. When a
						tide-tagged species page has a location, its
						<strong>Finding this bird</strong> card also shows the next high and
						low predictions at the nearest NOAA station, including the
						station's distance from that location.
					</li>
					<li>
						<strong>Where tags come from:</strong> tags are being moved to
						checkable rules that read each species' Wikipedia text and keep the
						sentence behind every tag. AI no longer assigns or changes tags.
						Tags already shown were assigned earlier and stay until a tested
						rule replaces each one. A species whose tags have not been evaluated
						yet shows <strong>Tags not yet available</strong> — that means
						unknown, not "none" — and a tag filter says how many species it
						could not check.
					</li>
					<li>
						Results always show your <strong>Seen/Need</strong> badge;
						enriched results may also show <strong>tag chips</strong>
						(the ones you filtered by light up), <strong>field craft</strong>,
						and <strong>IUCN status</strong>. Tap through to the full
						species page; the back link returns to your exact search.
					</li>
					<li>
						<strong>Jump to an answer</strong> — the <strong>On this page</strong>
						links below a bird's name list only the sections available for that
						bird. Choose Identification, Similar species, Finding this bird,
						seasonal distribution, Best time, reports, About, or Learn more to
						move directly to it. A closed Similar species or seasonal chart
						reopens automatically. These jumps keep your Field Guide search and
						return path intact.
					</li>
					<li>
						On any species page, the <strong>About</strong> card holds the
						article text (tap section headings to expand) and the
						<strong>Finding this bird</strong> card holds the field craft and
						tags. The field craft is
						<strong>AI-generated from the article — verify in the field</strong>;
						treat it as a knowledgeable friend's hunch, not gospel.
					</li>
					<li>
						The <strong>Identification</strong> card (after Your photos) is a
						representative photo and up to two sounds — song and call when we
						have them. Files stay on
						<a href="https://commons.wikimedia.org" target="_blank" rel="noopener">Wikimedia Commons</a>
						and
						<a href="https://xeno-canto.org" target="_blank" rel="noopener">xeno-canto</a>;
						this app stores only the links, so playback needs a network
						connection.
					</li>
					<li>
						A species page may show a <strong>Similar species</strong> card.
						Its pairs come from
						<a href="https://www.inaturalist.org" target="_blank" rel="noopener">iNaturalist</a>
						misidentification data — species that real observers demonstrably
						confused with this one, ranked by how often it happened. A pair with
						no matching eBird species is still listed in a footnote rather than
						silently dropped. Distinguishing notes are <strong>AI-generated and
						should be verified in the field</strong>. Four states can make the
						card absent or explanatory: <em>no confusions recorded</em> on
						iNaturalist (card hidden — honest empty, not missing data);
						<em>no iNaturalist match</em> for this species (the card says so);
						<em>data fetch failed</em> (the card says so and retries
						automatically); and <em>data still loading</em> for a newly added
						species (card absent until the background fetch lands).
						The card puts first the look-alikes <strong>recorded in your state</strong>
						in eBird's data. The state is the one the page's place is in: the place
						you searched on Home, or else your saved home. It is the state most
						eBird hotspots near that place are in, as on the Forecast. Any record
						counts, even a single stray, so a look-alike recorded there on under
						0.1% of checklists in every month is marked
						<strong>Rare in</strong> that state. Look-alikes never recorded there
						are folded under <strong>Not recorded in</strong> the state, with
						their number; open it to see them. <strong>Anywhere</strong> shows the
						whole list in iNaturalist's order, and Back and Refresh keep your
						choice. With no home set, when the place is near a border or out at
						sea and the hotspots don't agree on one state, or when no eBird data
						is loaded for that state yet, the card shows the whole list and says
						why.
						Tapping a similar species keeps your navigation trail intact,
						so you can explore comparisons and use <strong>Your path</strong> to
						retrace your steps.
					</li>
					<li>
						<strong>Name/code search</strong> covers the complete current eBird
						species taxonomy. Wikipedia notes fill when you load a species
						(or when that bird is already in a loaded region, life list, or
						photos). Loading a forecast area on
						<a href="/forecast/data">Hotspots &amp; data</a> is the big lever —
						a statewide load brings that state's whole avifauna into the
						guide.
					</li>
					<li>
						Any account may perform the <strong>first load</strong> of a
						species' Wikipedia notes; only admins may
						<strong>refresh</strong> existing data. Some species legitimately
						have taxonomy and links but no English Wikipedia article.
					</li>
				</ul>
                <h3>Parts of a Bird</h3>
                <p>The <a href="/parts-of-a-bird">Parts of a Bird</a> tab names the parts of a bird that field guides use for identification, such as the supercilium, the wing bars, primary projection or a gull's mirrors. There are sixteen drawings: a songbird, a shorebird, a duck, a gull, a raptor (an adult Red-tailed Hawk, perched rather than standing; its flight views add hawk marks such as the patagial bar, the carpal patch and the spread "fingers" of the wingtip), a heron (an adult Great Blue Heron in breeding plumage, with its plumes, bare lores and long bare legs; in flight its neck is folded back and its legs trail past the tail), a cormorant (an adult Double-crested Cormorant in breeding plumage, perched, with its bare orange throat skin, hooked bill and webbed feet; from below in flight the feet show beside the tail), an auk (an adult Common Murre in breeding plumage, standing upright on a rock, with its thin pointed bill and streaked flanks; from below in flight its dark feet show beside the short tail), a tubenose (an adult Sooty Shearwater on the water, with a close-up of its bill showing the nostril tubes and hooked tip; from below in flight, the silvery stripe along its underwing), a woodpecker (an adult male Downy Woodpecker clinging to a trunk, propped on its stiff tail, with its red nape patch, nasal tufts and spotted wings, and a close-up of a foot with two toes forward and two back), a hummingbird (an adult male Ruby-throated Hummingbird perched, with its red throat patch, the gorget, and the small white spot behind the eye; its wing is nearly all hand and has no alula), a gamebird (an adult male Ruffed Grouse with its crest raised and its banded tail spread, showing the comb over the eye, the dark ruff on the neck and the feathered legs), a loon (an adult Common Loon in breeding plumage, swimming low with its wings hidden, showing the striped necklace and the checkered back; in flight its feet trail past the tail), a grebe (an adult Horned Grebe in breeding plumage on the water, with its golden ear tufts, the "horns", and a close-up of a lobed foot), a pigeon (an adult wild-type Rock Pigeon, with its white cere, the bare skin round the eye, the green-and-purple neck patch, two black wing bars and the black tail band; from above in flight its white rump, from below its white underwing) and a parrot (an adult male Rose-ringed Parakeet, perched, with its hooked red bill and cere, the black-and-rose neck ring and the long tail, and a close-up of a foot with two toes forward and two back). Open one, then tap a part on the drawing or a name below it: the part is highlighted with a dashed outline and the line under the drawing says what to look for there, and whether it is often hidden. <strong>Main parts</strong> shows the parts you can usually see; <strong>All feather groups</strong> adds the rows of wing coverts and other feather groups (the swimming duck shows its wing groups in one view, and the swimming loon and grebe hide theirs). Each bird is drawn three ways: <strong>Standing</strong>, <strong>Flight, above</strong> and <strong>Flight, below</strong>. A part you pick stays picked when you switch, so you can see where the same feathers sit on the open wing; if a view doesn't show that part, the line under the drawing says which views do and switches to one when you pick it. The flight views add parts you only see on an open wing, such as the wing linings (underwing coverts), the axillaries (wingpits) and the alula. <strong>One wing, larger</strong> shows the body and one wing at a bigger size, handy on a phone. The drawings are simplified and use one model species each, so their colours are not those of every species. The smallest parts, such as the lores, are easiest to pick from the list.</p>
                <p>On a species page, field-guide part names in the <strong>Similar species</strong> notes and in the About card's <strong>Description</strong> section (or <strong>Description and taxonomy</strong>) are links, shown with a dotted underline. Each part is linked at its first mention in a note or section. A link opens Parts of a Bird on the drawing for the bird's group (ducks, geese and swans use the duck; gulls, terns and skuas the gull; sandpipers, plovers and their relatives the shorebird; hawks, eagles, falcons, the Osprey, vultures and owls the raptor; herons, egrets, bitterns, storks, ibises, spoonbills and cranes the heron; cormorants, the Anhinga, gannets, boobies, pelicans and frigatebirds the cormorant; murres, the Razorbill, guillemots, puffins, auklets and murrelets the auk; albatrosses, shearwaters, petrels, fulmars and storm-petrels the tubenose; woodpeckers, sapsuckers, flickers, barbets, toucans, honeyguides, jacamars and puffbirds the woodpecker; hummingbirds and swifts the hummingbird; grouse, ptarmigan, pheasants, partridges, quail, turkeys, guineafowl, curassows, guans and megapodes the gamebird; loons (divers) the loon; grebes the grebe; pigeons and doves the pigeon; parrots, parakeets, cockatoos and the New Zealand parrots the parrot; every other bird the songbird) with that part highlighted. Each drawing has an area for every part its birds' pages name, so the link stays on the bird's own drawing. A few of these areas only mark where a part would sit: the songbird also stands in for kingfishers, nightjars, cuckoos and other birds without their own drawing, so it outlines where a cere or a speculum would be, and the line under the drawing says the songbird has none (the duck's and grouse's cere, and the parakeet's speculum and wing bars, work the same way). When a drawing lacks a part altogether (a loon has no cere area), the link opens a drawing that shows it. A few words, such as carpal patch and fingers, mean something else on other birds, so they are linked only on raptor and owl pages, and subterminal band only on raptor, owl and gamebird pages; likewise foreneck, hindneck and head plumes are linked only on the heron group's pages, gular (gular skin, pouch or sac), throat pouch, pouch and totipalmate only on the cormorant group's pages, naricorns, nasal tubes, tubular nostrils and tube-nosed only on tubenose pages, zygodactyl only on woodpecker and parrot pages, nape patch only on woodpecker pages, gorget and postocular only on hummingbird and swift pages, eye comb, ruff and topknot only on gamebird pages, and ear tufts, ear fans and horns only on grebe pages, neck patch only on pigeon and dove pages, and neck ring only on parrot pages. Back, or the back link at the top of Parts of a Bird, returns to the species page with that section open. Field-guide terms are linked, and so are four plain words that are nearly always about the bird: rump, nape, flanks and mantle. The mantle opens a gull's gray mantle on gull, tern and skua pages and the back on every other drawing, and a gull's flanks open its sides. Other everyday words such as crown, back, breast or tail are not linked, and neither are other Wikipedia sections or the Finding this bird text.</p>
                <h3>Taxonomy — explore bird relationships</h3>
                <p>The <a href="/taxonomy">Taxonomy</a> tab explains orders, families, genera, species, and reporting categories. Open an order and a family to see its current species and counts. <strong>Sort</strong> lists orders, families and species in <strong>Alphabetical</strong> order (the default) or in <strong>Taxonomic order</strong>, which puts related birds next to each other as eBird checklists do; your choice stays as you browse. Opening an order keeps the page at that order, and opening a family takes you to its description. The description begins with the order and the family; select the order to go back to its list of families. The open order and family are highlighted. An order with more than twelve families, such as Passeriformes (songbirds), has a <strong>Filter families</strong> box that narrows its list by common or scientific name, and a family with more than thirty species has a <strong>Filter species</strong> box; while a filter is on, a banner says how many are shown, with <strong>Clear filter</strong>. A long species list ends with a link back to its order’s families. When you arrive from another page, such as a species page, its <strong>← Back to</strong> link is repeated where the page opens, as well as at the top. The introduction, Browse taxonomy, the family description and the family’s species list each fold and unfold from their headings; the introduction starts folded. On a species page, the family label opens its family with that species highlighted, and the order label opens its order; species links return to the detail page, preserving your place in the taxonomy browser.</p>
                <p>Classification comes from cached eBird taxonomy. Family descriptions are filled automatically in the background from Animal Diversity Web family accounts where available, otherwise from Wikipedia accounts verified through scientific names and Wikidata identities. Where a family page is sparse, accounts of its living species or genera may supply explicitly scoped natural history. Descriptions using several accounts link each source. These references supply natural history; eBird supplies current classification. AI writes a source-grounded study summary and separately checks its claims against the source. These summaries are not human-reviewed; their source, author attribution and reuse license are linked. ADW adaptations use CC BY-NC-SA 3.0; Wikipedia adaptations use CC BY-SA 4.0. Missing sources and pending descriptions are labeled. Admin → AI &amp; Cost has a separate Family descriptions model setting, defaulting to Sonnet 5 for both writing and checking, with Opus 5 also available. Admin shows coverage and failures, with family-only pause/resume and retry controls, including selecting individual gaps without replacing current descriptions; the main worker pause also applies. Successful descriptions refresh after six months, and changed classifications are rechecked. Failed refreshes keep the previous description. Opening a family does not mark its species Viewed. Your badges remain personal to your account.</p>
                <p>In Browse species, combine the Bird family filter with location, tags, and search. Type in Bird family to narrow its choices, then choose a family and Apply filters. Choose Relevance, Alphabetical, or Taxonomic order. Results are paginated in groups of 100, with totals and Previous/Next links; all matching species remain reachable. Taxonomic ordering awaits a taxonomy refresh if the metadata has not been loaded.</p>
                <p>Browse species, Taxonomy, and Viewed species accept exact banding codes, ignoring case (for example, OSPR for Osprey). Source codes may be ambiguous; all matching species remain available. Codes are taken from eBird, never generated from names. This release does not remap sightings or change Seen/Need calculations after taxonomy changes.</p>
				<h3>Special interest — birds to return to</h3>
                <p>On a species page, select <strong>☆ Special interest</strong> to save it. The filled star and pressed button show it is saved; select again to remove it. Both Seen and Need birds can be saved. Open the <a href="/special-interest">Special interest</a> Field Guide tab to search your collection, sort alphabetically or by recently saved, and remove birds. Selections stay until you remove them and follow your account across devices, including viewer accounts. People sharing a login share its collection.</p>
                <p>In Browse species, choose <strong>Special interest only</strong> to combine your saved birds with search, family, tags and country/region filters. Location filters use loaded historical reports; missing coverage is not absence. Saving a bird does not change your life list, Seen/Need, viewing history, trip stops or rankings, and sends no notifications. Retired codes remain in the collection with an unavailable label and can still be removed. A failed save shows a retry control; account changes require reloading the page.</p>
				<h3>Viewed species — your learning history</h3>
				<p>
					Opening a species page records it in your account's
					<a href="/viewed">Viewed species</a> collection, also available as a Field Guide tab.
					<strong>Viewed in app</strong> means you opened its page;
					<strong>Seen</strong> still means it is on your life list. The viewed
					indicator appears after saving, and also appears in Field Guide results.
				</p>
				<ul>
					<li>Search your collection by name or code, sort by most recent or
						alphabetically, and see first/last viewed dates (shown in UTC).</li>
					<li>Use <strong>Study list</strong> to switch between Viewed species and
						<strong>Not yet viewed</strong>. Not yet viewed means no recorded page visit
						in this account, independently of Seen/Need on your life list. It includes
						visits from before tracking began, while paused, or since cleared.</li>
					<li>Use <strong>Group by → Bird family</strong> for collapsible classification
						groups, or <strong>Country</strong> to study birds reported in a place.
						Countries remain alphabetical. Choose Taxonomic order to put related species together and order families taxonomically. Otherwise families remain alphabetical. Not-yet-viewed species default to alphabetical sorting.</li>
					<li>Only countries containing species in your selected study list and search
						are shown, with distinct species counts before you open them. Country
						groups load their species when you open them, using the app's historical eBird
						reports from any month. Country membership updates automatically when
						report data changes. A bird can appear in several countries. The dates
						and coverage note describe the loaded data, not its complete range or
						current presence. An omitted country does not establish absence;
						birds without mapped reports remain available in the other groupings.</li>
					<li>Large lists show 100 species at a time with <strong>Show 100 more</strong>
						and a visible total. Opening a species preserves the study filters and
						group in its return link. Open and close groups to keep the list manageable.</li>
					<li>History belongs to the signed-in account, including family viewers.
						It follows that account across devices. People sharing a login share
						its history; your owner's shared life list stays separate.</li>
					<li>Only displayed pages count. Hover previews and background refreshes
						do not. History begins with this feature; earlier visits are not reconstructed.
						If saving fails, the page remains usable and offers <strong>Retry</strong>.</li>
					<li><strong>Pause recording</strong> keeps existing history; Resume records
						future visits. <strong>Clear history</strong> asks for confirmation and
						removes your viewing records, leaving your life list unchanged.
						Species removed from the current taxonomy remain listed by code when
						their name is no longer available.</li>
				</ul>
				<h3>Where it is through the year</h3>
				<p>
					Open <strong>Field guide</strong>, choose a species, and scroll to
					<strong>Where it is through the year</strong>, above Best time of year.
					The section starts expanded; tap Hide or its heading to collapse it, then Show to reopen.
					Closing it keeps your chart selections while you stay on this species.
					This chart shows seasonal patterns in loaded historical eBird reports.
					It does not track individual birds or show live sightings.
				</p>
				<ul>
					<li>
						<strong>Read the grid.</strong> Months run left to right, with northern
						latitudes at the top and southern latitudes at the bottom. Darker green
						means a higher share of checklists reported the bird. A band shifting
						north or south across the months suggests seasonal movement; a band
						staying at the same latitude suggests year-round presence. The summary card
						above the chart describes patterns supported by the loaded data.
					</li>
					<li>
						<strong>Choose the geography.</strong> The chart starts with <strong>By continent → All continents</strong> on both phone and desktop. Use <strong>World</strong> for
						the combined view or <strong>By continent</strong> to compare continents.
						The continents selector lets you choose which ones to show.
						<strong>Latitudes → Species range</strong> shows occupied bands with
						a buffer on each side; <strong>Full globe</strong> shows all bands
						from 90°N to 90°S. Regions are assigned by their centre point, so
						the grid is an overview rather than a precise range map. Latitude
						labels and the readout include geographic landmarks for orientation.
					</li>
					<li>
						<strong>Explore a month and place.</strong> Tap a square to see its
						reporting rate and the regions behind that latitude band. On a phone,
						you can also use the month slider or ◀ ▶ buttons. The region list
						shows January–December patterns, sorted by each region's highest
						monthly rate, with up to 40 regions available. Use <strong>Show all</strong> (or
						<strong>Show top 40</strong> when a band has more) to expand the initial eight. Tap a region to show its full-year chart
						in <strong>Best time of year</strong> below.
					</li>
					<li>
						<strong>Find the strongest region this month.</strong> The readout names the
						region with the highest reporting rate among those with at least 40 checklists
						in the selected month. Tap that line to chart its year. This searches the same
						up to 40 regions as the list, chosen by annual peak; another region outside
						those 40 may be stronger this month. “None with 40+ checklists” means the
						available regions lack enough checklists, not that the bird is absent.
					</li>
					<li>
						<strong>Choose the colour scale.</strong> <strong>Absolute</strong> uses fixed reporting-rate
						bands. <strong>Relative</strong> makes seasonal changes easier to see for birds
						with low reporting rates: colours show fractions of this bird's highest grid
						rate under the selected averaging method. The legend names that peak's rate,
						latitude band, continental column and month. The scale covers all loaded
						months and geography, including hidden columns. The grid and region strips
						share it; an individual region can exceed the aggregate peak. Readout rates
						and counts stay absolute. This choice is saved for your account in this browser.
					</li>
					<li>
						<strong>Choose how reports are averaged.</strong> <strong>Equal weight</strong>
						gives each country equal weight within its continent, then each
						continent equal weight in World. Regions within a country are still
						weighted by checklists. <strong>By checklists</strong> gives more weight
						to places with more checklists, so heavily birded places count more.
						The <strong>N of M checklists</strong> line shows the reported and total
						checklist volumes contributing to the selected cell. Reported counts are
						rounded estimates from reporting frequencies and checklist totals. Under
						Equal weight, the percentage can differ from N divided by M; countries
						left out of the average contribute to neither count.
					</li>
					<li>
						<strong>Zero, small samples, and missing data differ.</strong> Grey
						means the bird was not reported in the loaded checklists. A diagonal
						slash means nothing is loaded. A dash marks small samples: in Equal
						weight, one or more countries with fewer than 40 checklists were
						excluded, and the cell cannot be rated if all were excluded. In By
						checklists, the whole cell has fewer than 40 checklists; its rate is
						still available in the readout. Missing data never proves absence.
					</li>
					<li>
						<strong>Check the coverage.</strong> The card identifies what is loaded.
						Each region uses its stored historical years, which may differ from
						other regions. A gap note marks months when every loaded region is
						below 0.5% of checklists; it does not mean the bird is absent worldwide.
					</li>
				</ul>
				<h3>Best time of year</h3>
				<ul>
					<li>
						Species pages show a <strong>Best time of year</strong> card
						comparing the closest loaded region with sightings against the
						region where the bird is most frequent overall (region names
						include their country, like "Bornholm, Denmark"). Tap either
						place to switch the chart. “Closest” measures to the region's
						reported extent — zero when your home is inside it — rather than
						to a distant state or country center. The card's frequencies still
						average the whole named region; use "Where should I go?" for county
						and hotspot detail — it leaves a breadcrumb back to the bird and
						the field guide. Trip stops link straight to the forecast for the
						trip's month.
					</li>
				</ul>
				<h3>Check nearest reports</h3>
				<ul>
					<li>
						Open any bird in <strong>Field guide</strong>, then find
						<strong>Nearest reports</strong> on its species page
						and tap <strong>Check nearest reports</strong>. This searches recent
						reports from your saved home. Choose a 1, 7, 14, or 30-day window and
						any distance or a finite distance. It requires a saved home and an eBird
						API key. It is shown for every species, including ones already on your
						life list — useful when you've seen a bird out of season or out of its
						usual range and want to know where else it is being reported.
						Results show distance, location, date, source, and a checklist link when available.
						Below the controls, <strong>Every year … on eBird's map ↗</strong> opens
						eBird's map of the bird around your home with all years shown, for
						sightings older than the window: a map centred on home reaching about
						the chosen distance each way (eBird's map shows a rectangle, so its
						corners reach a little farther), or with any distance, your home state. The same link,
						<strong>Sightings … every year, on eBird's map ↗</strong>, sits under
						the species' name at the top of the page.
					</li>
					<li>
						<strong>How the lookup works.</strong> eBird's own nearest-report
						search struggles with a common bird a long way from where it
						lives — it can run for a full minute and then fail. The app
						asks that endpoint and, if it has not answered within a few
						seconds, searches its own region list <em>at the same time</em>
						— first real answer wins. The region search looks first where
						historical reports place the bird in the months covered by your
						search, then where it has been reported in other seasons.
						Within each group it checks closer regions first. Regions with
						unknown history remain searchable, followed by regions with no
						recorded historical reports. History guides the search; it does
						not guarantee a bird is present or absent today.
						A region search says so: "found by
						searching N regions". Those distances are exact. What that
						search can't claim is the whole world — a few places have no
						usable boundary data — so when it finds nothing it says how many
						regions it checked and links you to eBird's map for the species,
						rather than telling you the bird is nowhere.
					</li>
					<li>
						If a need alert for this bird saved a checklist that the feeds
						checked just now did not return, the species page lists it under
						<strong>From your alerts</strong>, with the place, distance from
						home, and sighting time stored when the alert was sent. That line
						is separate from the live reports: it is not marked accepted or
						unconfirmed, and it is not a map pin. It appears in recent
						reports only when that card is centered on your home and the
						stored distance is inside its radius; a searched place hides it.
						The nearest card repeats it only when it is closer than the live
						nearest rows.
					</li>
				</ul>
			</div>
		{/if}

		<!-- Need alerts -->
		<button
			class="toggle"
			class:open={open === 'alerts'}
			aria-expanded={open === 'alerts'}
			onclick={() => toggle('alerts')}
		>
			<span class="ico">🔔</span>
			<span class="title">Need alerts</span>
			<span class="chev">{open === 'alerts' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'alerts'}
			<div class="body">
				<p>
					Every 30 minutes (or as often as you choose, from 15 minutes to 6
					hours) the app checks eBird's <em>notable</em> (rare /
					review-worthy) reports near your home and sends a notification when
					one is a species <strong>you still need</strong> — "Lifer nearby:
					Snail Kite · Sweetwater Wetlands · 12 mi from home." Notifications
					come from the birds app itself — no other app needed. One-time
					setup, on each device you want alerted:
				</p>
				<ol>
					<li>
						<strong>On iPhone: use the installed app</strong> — notifications
						only work from the Home-Screen version. If you haven't installed
						it: open the site in Safari → Share → <em>Add to Home Screen</em>.
					</li>
					<li>
						Open Settings → <strong>Need alerts</strong> → tap
						<strong>🔔 Enable notifications on this device</strong> and Allow
						when your phone asks.
					</li>
					<li>
						Tap <strong>Send test notification</strong> — it should appear
						like a normal notification from <strong>birds</strong>.
					</li>
					<li>
						Pick a radius, how often to check for new reports, and a re-alert
						window, tick
						<strong>Enable need alerts</strong>, and save. Done.
					</li>
				</ol>
				<ul>
					<li>
						Alerts need your <strong>home location</strong> and
						<strong>eBird API key</strong> set (distances are measured from
						home, and the scan runs under your own eBird account).
					</li>
					<li>
						The <a href="/alerts">Alerts</a> page keeps every alert as sent,
						with a <strong>species page →</strong> link on each row, links to
						the triggering eBird checklists, and each report's own local
						observation time.
					</li>
					<li>
						Each account gets its own alerts (matched to that person's life
						list); enroll as many of your own devices as you like. Settings
						lists every enrolled device by name ("iPhone · Safari") with when
						it was enrolled, marks the one you're holding, and each has a
						<strong>Remove</strong> button to stop its alerts. A device
						enrolled before naming existed shows a generic label — tap
						Enable again on that device to name it.
					</li>
					<li>
						You're alerted about a species at most once per re-alert window
						(default 7 days), at most 5 alerts per scan, and
						"(unconfirmed)" in the title means the report hasn't been
						reviewed yet. Every report alerts with its full location —
						including personal (non-hotspot) locations — and tapping the
						notification opens the eBird checklist that triggered it (or the
						species page when eBird has no checklist link). The
						<a href="/alerts">Alerts page</a> lists every triggering report,
						linked whenever eBird provides the checklist. The time on the
						right of each row is when the alert was sent. For the first 24
						hours it uses minutes or hours; after that it uses local calendar
						days, so older alerts from the same day show the same age. The
						sighting clock stays on the report line.
					</li>
					<li>
						No notification arriving? Check your phone allows notifications
						for the birds app, and that Focus/Do&nbsp;Not&nbsp;Disturb isn't
						silencing it — <strong>quiet hours</strong> = your Focus schedule.
					</li>
					<li>
						Dismissed a notification too fast? Every alert also lands on the
						<a href="/alerts"><strong>Alerts page</strong></a> (menu → 🔔
						Alerts), exactly as it was sent.
					</li>
				</ul>
			</div>
		{/if}

		<!-- Maps & tips -->
		<button
			class="toggle"
			class:open={open === 'maps'}
			aria-expanded={open === 'maps'}
			onclick={() => toggle('maps')}
		>
			<span class="ico">🛰️</span>
			<span class="title">Map tips</span>
			<span class="chev">{open === 'maps' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'maps'}
			<div class="body">
				<ul>
					<li>
						<strong>🛰 Satellite / 🗺 Map</strong> — the toggle on any map flips
						between the road map and a satellite/hybrid view.
					</li>
					<li>
						<strong>Pick on map</strong> — on the planner, tap the map to set your
						start point precisely (see “Plan a trip” above).
					</li>
					<li>
						<strong>Map links</strong> — the little map icons next to a stop or
						sighting open that exact point in Google Maps.
					</li>
				</ul>
			</div>
		{/if}

		<!-- Admin: AI & Cost -->
		<button
			class="toggle"
			class:open={open === 'worker-control'}
			aria-expanded={open === 'worker-control'}
			onclick={() => toggle('worker-control')}
		>
			<span class="ico">⏸</span>
			<span class="title">Admin: Worker control</span>
			<span class="chev">{open === 'worker-control' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'worker-control'}
			<div class="body">
				<p class="lead">
					Admins can pause and resume the background worker from the
					<strong>Status</strong> tab on the Admin page.
				</p>
				<ul>
					<li>
						<strong>Pause is cooperative</strong> — an API request already in flight
						finishes so a paid result is not thrown away. The worker then preserves
						the current job and stops before the next species or location.
					</li>
					<li>
						Queued work remains visible and does not consume retry attempts while
						paused. Choose <strong>Resume worker</strong> to continue the same queue.
					</li>
					<li>
						The pause setting survives worker restarts and deployments until an
						admin explicitly resumes it.
					</li>
					<li>
						<strong>Server health</strong> (its own Admin tab) opens with cards that
						refresh every 30 seconds while the tab is open. Each card reads on its own,
						so if one cannot be read it says why and the others still show.
						<ul>
							<li>
								<strong>Worker</strong>: whether the background worker is running,
								paused or not responding, when it last checked in, and what it is doing.
							</li>
							<li>
								<strong>Job queue</strong>: exact counts for every kind of background
								job: running, waiting, and failed in the last day and week, with the
								last success and the typical and longest run time over the week.
								Scheduled checks (alerts, species information, family descriptions,
								tag checks) show when they next run. While parked until that time they
								are not counted as waiting work; once due, overdue or retrying after a
								failure, they are. Finished jobs are kept 90 days.
							</li>
							<li>
								<strong>Sightings connectors</strong>: for each outside source
								(Norway, Sweden), whether its connector program is checking in
								(Online, Quiet, Offline), what it is loading, its last load, the
								refresh setting with the oldest loaded region, the version it last
								reported (flagged if it differs from the app's) and since when it
								has been running. <strong>Tokens and loads</strong> opens the source
								on the Sources tab.
							</li>
							<li>
								<strong>Database</strong>: free space on the server's disk, the
								database's size, its main memory settings, and how often reads were
								answered from Postgres's memory. Those percentages are totals since
								the statistics began; a miss may still come from the server's file
								cache rather than the disk.
							</li>
							<li>
								<strong>Backup</strong>: when the nightly backup last copied the database
								from the server, and how big the copy was. The backup runs on your Mac and
								records each successful copy on the server; one older than 26 hours, or
								none recorded at all, is flagged.
							</li>
							<li>
								<strong>Biggest tables</strong>: each table's size, its indexes, and an
								estimated row count (Postgres's own estimate, not an exact count).
							</li>
							<li>
								<strong>Loaded data</strong>: how many countries, states and provinces,
								counties and hotspots have bar-chart data, how many species were
								recorded at those places, and how far species information (Wikipedia,
								look-alikes, AI notes, photos and sounds) has got.
							</li>
						</ul>
					</li>
					<li>
						Below the cards, <strong>Memory</strong> shows the web app's
						memory right now, the worker's latest reading, a 7-day memory chart for
						each with its restart limit, and every run in that week. A new run means
						the process started again, after a deploy or a restart. A clean worker
						shutdown is labeled; other end causes stay unknown because the app cannot
						prove whether a deploy, crash, or memory restart caused them.
						Samples are taken every 5 minutes and kept for 7 days. Refresh the page
						for current memory numbers.
					</li>
					<li>
						<strong>Metrics</strong> (its own Admin tab) shows how the app behaves over
						days. <strong>Slow pages</strong> lists every request that took longer than
						0.75 seconds, kept 30 days. For each page (by its kind, such as
						/species/[code], never a particular bird or place) it shows how many were
						slow this week and the week before, the typical and worst time, when the
						first part of the page was ready, and whether it got slower. Pick a deploy
						to see only requests served by that version, to tell whether a release made
						a page slower. The latest slow requests show where their time went
						(database, eBird, Google or AI). Fast requests are never recorded, so this
						shows what is slow and whether it is getting worse, not how fast the site
						usually is. <strong>eBird traffic</strong> counts every request the app makes to
						eBird: the website API, bar-chart loads, life-list downloads, checklist
						pages and eBird sign-in. For the last 7 and 30 days it shows how many
						requests went to each kind of endpoint, how often the app answered from
						its own saved eBird data instead, how long a request typically took, how
						much data came back, and how many were rate limited or failed. It also
						shows who asked (the web app, for pages people open, or a background job
						such as a frequency load) and a bar for each of the last 30 days. Counts
						are saved every minute, so they are approximate: a crash can lose the last
						minute. Only the kind of request is stored, never a place, species,
						checklist or account. Daily totals are kept for 400 days.
					</li>
				</ul>
			</div>
		{/if}

		<!-- Admin: AI & Cost -->
		<button
			class="toggle"
			class:open={open === 'ai-cost'}
			aria-expanded={open === 'ai-cost'}
			onclick={() => toggle('ai-cost')}
		>
			<span class="ico">🤖</span>
			<span class="title">Admin: AI &amp; Cost</span>
			<span class="chev">{open === 'ai-cost' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'ai-cost'}
			<div class="body">
				<p class="lead">
					Admins only — the <strong>AI &amp; Cost</strong> tab on the Admin page
					controls which Claude model powers each AI surface and shows what
					it's costing.
				</p>
				<ul>
					<li>
						<strong>Model choice is per surface</strong> — Family descriptions,
						Enrichment (worker batch jobs), Guidance (live trip requests) and
						Tag rules are chosen independently. <strong>Tag rules</strong> is
						the model that writes AI drafts of tag rules from the Tags tab
						(Claude Opus 5 unless you change it); a draft is rare and may make
						a second call if the first fails validation. Picking a different model opens a confirmation
						showing the current and new rates and the cost multiplier; the
						change <strong>applies to future calls only</strong> — nothing
						already generated is regenerated.
					</li>
					<li>
						<strong>The meter stores tokens, not dollars</strong> — every AI
						call's token counts are recorded, and dollars are computed at
						read time using the rates in effect when each call ran, so
						historical spend never reprices when rates change. Today /
						7-day / 30-day / all-time totals sit above the model controls.
					</li>
					<li>
						<strong>Compare Lab runs are real spend</strong> — benchmarking a
						species across several models calls each one for real and is
						included in the totals above, same as any other AI call.
					</li>
					<li>
						A call can be <strong>served by a different model than
						requested</strong> when the provider falls back — those rows show
						"requested → served" so the discrepancy is never hidden.
					</li>
					<li>
						The <strong>ledger starts at deploy</strong> — recent calls before
						this feature shipped were not recorded and are not shown.
					</li>
				</ul>
			</div>
		{/if}

		<!-- Admin: Tag rules -->
		<button
			class="toggle"
			class:open={open === 'tag-rules'}
			aria-expanded={open === 'tag-rules'}
			onclick={() => toggle('tag-rules')}
		>
			<span class="ico">🏷️</span>
			<span class="title">Admin: Tag rules</span>
			<span class="chev">{open === 'tag-rules' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'tag-rules'}
			<div class="body">
				<p class="lead">
					Admins only — the <strong>Tags</strong> tab on the Admin page is where a
					tag moves from the old AI annotations to checkable rules, one tag at a
					time. Nothing changes for users until a rule set passes its blind test
					and you activate it.
				</p>
				<ul>
					<li>
						<strong>Two kinds of rule.</strong> A rule set can list whole
						families or genera ("every albatross, petrel and shearwater") and
						can look for wording in each species' Wikipedia article ("feeds far
						out at sea"). Wording rules can be limited to certain families, so a
						phrase only counts where it means what the tag means. The page shows
						a rule set in plain language under <strong>Show rules</strong>.
					</li>
					<li>
						<strong>Preview before anything else.</strong> On each proposal,
						<strong>Preview</strong> runs the rules over every species (about a
						minute, no AI, no cost) and shows how many species they would tag,
						how many of today's tags they keep, lose and add, and example
						sentences. It is a description, not a verdict. A Preview goes
						<strong>out of date</strong> when species data changes; run it again.
					</li>
					<li>
						<strong>Cross-check, then approve.</strong> An independent reviewer
						checks the rules together with their current Preview. You can only
						approve rules the reviewer approved, reviewed against the Preview
						that is still current — if the data changed in between, Preview again
						and get a new cross-check.
					</li>
					<li>
						<strong>The blind test.</strong> You label a random sample of birds
						without seeing what the rules or the old tags said. Each page shows
						the bird's name, its article and, below it, the opening of
						its <strong>family's Wikipedia article</strong>; you answer from
						both. <strong>Fetch family articles</strong> (in Blind tests) loads
						any family articles still missing — a blind test cannot start until
						every family in it has one. If the question or the page layout
						changes, an open blind test takes no more answers: abandon it, press
						<strong>Design blind test</strong> again, then start a new one.
					</li>
					<li>
						<strong>Confirm whole families.</strong> When the rules tag a family
						or genus whole (albatrosses, petrels…), a labelling blind test lists
						them with their page counts. Tick the ones where every species
						clearly fits, and their unanswered pages in that blind test are answered
						Yes by the confirmation, then skipped when you label. It applies to that
						blind test only. Leave a family unticked if some species might not fit.
						The gate report shows how many answers came from confirmations.
					</li>
					<li>
						<strong>Rules below the mark.</strong> The blind test grades the rules
						against your answers: of the birds the rules tag, how many you said
						Yes to. If that is under the mark but none of the must-not birds is
						tagged, <strong>Activate…</strong> can still switch the tag to the
						rules: its dialog asks you to tick that you want them anyway. The
						activation records that you did. A switch benchmark must still pass
						first.
					</li>
					<li>
						<strong>Tag rules model.</strong> "Draft rules with AI" uses the
						model chosen under AI &amp; Cost → Model choice → Tag rules. An AI
						draft is only a proposal: it goes through Preview, cross-check,
						approval and the blind test like any other.
					</li>
				</ul>
			</div>
		{/if}

		<!-- Admin: Taxonomy refresh (td-6093ae) -->
		<button
			class="toggle"
			class:open={open === 'taxonomy-refresh'}
			aria-expanded={open === 'taxonomy-refresh'}
			onclick={() => toggle('taxonomy-refresh')}
		>
			<span class="ico">🧬</span>
			<span class="title">Admin: Taxonomy refresh</span>
			<span class="chev">{open === 'taxonomy-refresh' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'taxonomy-refresh'}
			<div class="body">
				<p class="lead">
					Admins only — the <strong>Taxonomy</strong> tab on the Admin page. eBird
					updates its taxonomy once a year, usually in October or November:
					species are split, lumped, renamed or added. This app keeps its own
					copy and follows only when you refresh it there. The tab shows our
					version and eBird's latest, with <strong>Update available</strong> when
					they differ.
				</p>
				<ol>
					<li>
						<strong>Back up, sync and compare.</strong> When eBird says its
						update is complete, press it. In the background it saves today's
						taxonomy, fetches eBird's, saves the new one, and compares the two.
						Each step shows as it finishes; if one stops, <strong>Try again</strong>
						continues from that step. Straight away the species list, names,
						tags and photo matches switch to the new taxonomy, and a species
						eBird removed stops appearing in forecasts until step 3. Sightings
						from other sources (such as Norway's Artsobservasjoner) are
						re-matched too: a scientific name eBird no longer uses is followed
						through the names eBird used before, so a bird moved to a new genus
						keeps its species. <strong>Other sources</strong> on the run lists
						what moved; a taxon left without a species is matched by hand in
						Admin → Sources → Unmatched taxa.
					</li>
					<li>
						<strong>Read the changes.</strong> Counts by kind (removed, added,
						renamed, a different category) and every changed bird, with how many
						stored locations hold it.
					</li>
					<li>
						<strong>Refresh affected locations.</strong> Reloads the frequencies
						of every listed location from eBird, one request each, in the
						background, using your eBird account login (saved in Settings). The
						list includes locations holding a changed species, locations whose
						stored names now match a species, and, to be safe, locations loaded
						since the last sync. Progress shows on the card;
						<strong>Retry unfinished</strong> queues again whatever failed or was
						not reached.
					</li>
					<li>
						<strong>Life lists.</strong> Ask every user to sync their life list
						(Settings → Life list), so eBird's conversions of their records reach
						this app.
					</li>
				</ol>
				<p>
					Every refresh keeps a backup of the taxonomy from before and after
					its sync, and its list of changes, under <strong>History</strong>.
				</p>
			</div>
		{/if}

		<!-- Admin: Sources (td-9fe839) -->
		<button
			class="toggle"
			class:open={open === 'admin-sources'}
			aria-expanded={open === 'admin-sources'}
			onclick={() => toggle('admin-sources')}
		>
			<span class="ico">🌍</span>
			<span class="title">Admin: Sources</span>
			<span class="chev">{open === 'admin-sources' ? '▾' : '▸'}</span>
		</button>
		{#if open === 'admin-sources'}
			<div class="body">
				<p class="lead">
					Admins only — the <strong>Sources</strong> tab on the Admin page, one card
					per source (Artsobservasjoner for Norway, Artportalen for Sweden).
				</p>
				<ul>
					<li>
						<strong>Refresh → Refresh loaded regions</strong> (Off, Weekly, Every 2
						weeks, Monthly; then <strong>Save</strong>) sets how often each loaded
						region reloads on its own. One region reloads at a time across all
						sources, and about one automatic reload is queued an hour at most, the
						one with the oldest reports first. A refresh that fails
						keeps the previous reports and is tried again the next interval. Off
						stops new automatic reloads; nothing users see changes until a reload
						finishes.
					</li>
					<li>
						<strong>Reload loaded regions (N)</strong> queues a reload of every
						loaded region now, whatever its age. In <strong>Loads</strong>, a reload
						the app started itself shows <strong>Auto</strong>.
					</li>
					<li>
						<strong>Alerts.</strong> When a load brings taxa that match no eBird
						species and weren't already waiting in <strong>Unmatched taxa</strong>,
						or an automatic refresh fails for good, a notification goes to every admin
						device with notifications on (Settings → Need alerts → <strong>Enable
						notifications on this device</strong>), whether or not need alerts are
						on. It is sent once: when at least one device takes it, it is not
						sent again, so a device that couldn't be reached then misses it (the
						source's card in Admin → Sources still shows what needs you). Rarely, a device may show the
						same notification twice. Tapping a taxa
						alert opens <strong>Unmatched taxa</strong>, where they show
						<strong>New</strong>; a failure alert opens the source's card. An alert
						is skipped if you matched the taxa, or a later load replaced the failed
						one, before it went out. The card also says how many taxa need a match,
						and which automatic refreshes failed.
					</li>
					<li>
						<strong>Connector.</strong> Each source's connector program checks in
						every 10 seconds while it waits for work. The badge reads
						<strong>Online</strong> (heard from in the last 2 minutes),
						<strong>Quiet</strong> (2–5 minutes) or <strong>Offline</strong> (longer);
						it is the reading from when the page loaded ("As of …"), and
						<strong>Live status in Server health</strong> opens the live card.
						If an active source's connector has been silent for 15 minutes, a
						notification goes to the admin devices with notifications on
						("Sweden connector offline"), and one more when it checks in again
						("back online"); tapping either opens Server health. Each counts as sent
						once the push service accepts it for at least one admin device, so a
						device that couldn't be reached then misses it. A silence that ends
						before the app's next check (every 5 minutes) is not reported, and if the
						connector is back before the first notification went out, neither is
						sent. Switching a source off or revoking its token sends nothing. These
						come from the app's own background worker, so if the whole server is
						down nothing can be sent. The Server health tab's Worker card shows
						that.
					</li>
					<li>
						<strong>Nominate subspecies match on their own.</strong> A name like
						<i>Pica pica pica</i> (the last word repeating the species) is matched
						to eBird's <i>Pica pica</i> when that is exactly one eBird species and
						eBird has nothing of its own under the full name; it shows as
						"matched as its species (nominate subspecies)". Any other subspecies
						still waits for you: <i>Corvus corone cornix</i> is the Hooded Crow,
						not the Carrion Crow. Your own match always wins.
					</li>
				</ul>
			</div>
		{/if}
	</div>

	<p class="foot">
		Bird data from <a href="https://ebird.org" target="_blank" rel="noopener"
			>eBird.org</a
		>. Questions or ideas? Just ask Gaylon.
	</p>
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
	.sections {
		display: flex;
		flex-direction: column;
	}

	.toggle {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		text-align: left;
		padding: 14px;
		margin-bottom: 6px;
		border: 1px solid var(--border);
		border-radius: 8px;
		background: var(--card);
		color: var(--text);
		font-family: inherit;
		font-size: 0.98rem;
		font-weight: 700;
	}
	.toggle:hover {
		background: var(--bg);
	}
	.toggle.open {
		border-color: var(--accent);
		background: var(--accent-soft);
		border-bottom-left-radius: 0;
		border-bottom-right-radius: 0;
		margin-bottom: 0;
	}
	.ico {
		font-size: 1.15rem;
		width: 26px;
		text-align: center;
		flex-shrink: 0;
	}
	.title {
		flex: 1;
	}
	.chev {
		font-size: 0.8rem;
		color: var(--muted);
		flex-shrink: 0;
	}

	.body {
		border: 1px solid var(--accent);
		border-top: none;
		border-radius: 0 0 8px 8px;
		padding: 14px 18px;
		margin-bottom: 6px;
		background: var(--card);
		font-size: 0.9rem;
		line-height: 1.7;
		color: var(--text);
	}
	.body .lead {
		color: var(--muted);
		margin-bottom: 10px;
	}
	.body h3 {
		font-size: 0.92rem;
		font-weight: 700;
		margin: 14px 0 4px;
	}
	.body h3:first-of-type {
		margin-top: 4px;
	}
	.body ul {
		list-style: none;
		padding: 0;
		margin: 0;
	}
	.body li {
		position: relative;
		padding: 4px 0 4px 18px;
	}
	.body li::before {
		content: '•';
		position: absolute;
		left: 2px;
		color: var(--accent);
		font-weight: 700;
	}
	.body p {
		margin: 0 0 8px;
	}
	.body ol {
		margin: 0 0 8px;
		padding-left: 22px;
	}
	.body ol li {
		padding: 4px 0;
	}
	.body ol li::before {
		content: none; /* numbered items keep their numbers, not bullets */
	}
	.body ol li::marker {
		color: var(--accent);
		font-weight: 700;
	}
	.body code {
		font-family: ui-monospace, monospace;
		font-size: 0.85em;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 4px;
		padding: 1px 5px;
		word-break: break-all;
	}

	.foot {
		margin-top: 20px;
		padding-top: 14px;
		border-top: 1px solid var(--border);
		text-align: center;
		color: var(--muted);
		font-size: 0.82rem;
	}
	.foot a {
		color: var(--link);
	}

	@media (min-width: 640px) {
		.page {
			padding: 24px;
		}
		h1 {
			font-size: 1.6rem;
		}
	}
</style>
