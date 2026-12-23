# 0023 Everyday tools that need no account

**Question:** Which tools make Kid useful every day and can ship today, with no key, sign-up or
approval wait? And where must code, not the model, do the work?

**What the leaders do:** assistants from the big labs hand arithmetic, dates and conversions to
code or a sandbox, because models get sums wrong. They mark map and listing data as untrusted and
as possibly out of date, and they say when travel times ignore traffic.

**Decision:**
- **Weather** (`weather_forecast`): Open-Meteo, a daily forecast for up to 7 days.
- **Currency** (`currency_convert`): open.er-api.com market rates, kept for an hour. Code does
  the sum and says it is the market rate, not a bank's.
- **Calculator** (`calc_evaluate`): its own small parser, never `eval`. It handles brackets,
  powers, `%`, "15% of 42000" and thousands separators, and refuses anything else with the reason.
- **Maps**: `maps_drive` (distance, and time without traffic, by OSRM) and `maps_nearby` (places of one
  kind within 3 km, by Overpass, nearest first, fenced as untrusted). Places are found with
  Nominatim. When "Rumuola, Port Harcourt" finds nothing, it looks for "Rumuola" only inside a box
  around Port Harcourt, never anywhere in the country, so it can't route to the wrong city. It
  respects the OpenStreetMap usage policies: a real User-Agent and one search a second. Overpass is
  busy at times, so a mirror is tried next. Map data in Nigeria is thin: the tool says so and tells Kid
  to search the web too.
- **Lists and notes** (`lists_add`, `lists_show`, `lists_remove`): in the harness's own database.
  An add happens once per key, duplicates aren't added twice, and items are closed, never deleted.
- **Repeating reminders**: daily, weekdays or weekly at the same local wall-clock time, across clock
  changes. Times missed while the server was down are skipped, not sent in a burst. Each send is
  keyed by the reminder and its time, so it goes out once.

Reminders, lists and the calculator are built in and always offered. Weather, currency and maps are
always connected, since they need no credentials.

**Not built yet:** quiet hours, maps outside OpenStreetMap, and currency rates from a named bank.
