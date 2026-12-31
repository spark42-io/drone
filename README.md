# Wing Range

Single-page planner for fixed-wing drone range and reachability. The map shows a one-way envelope and an out-and-back radius; point-to-point mode checks whether a destination is inside the reserve-limited reach.

The client is Vite and TypeScript, the same front-end toolchain as the ORBITAL web package. The globe is Cesium, as in that client. Calculations run in the browser. Physics lives in `src/physics` and does not import UI or map code.

The screen is one 3D map with the plan on the left and the flight along the bottom. Pick an aircraft, set payload, cruise height and wind, and read how far it can fly. The selected aircraft flies the calculated path on the map. Everything else sits under **All settings**.

## Run

```bash
npm install
npm run dev
```

The dev server listens on `http://127.0.0.1:43187`.

```bash
npm test
npm run build
```

## Using it

1. **Start and finish.** Type a place or coordinates, press the pin button and click the map, or drag a pin. **Use my location** is in the start box. Clicking the map also offers **Start here** and **Finish here**.
2. **How far.** The bold blue shape is as far as it can go and come home. The lighter one is one way. Point at the map, or tap it, to check a single spot. The aircraft flies the longest out-and-back trip, into the wind first.
3. **Can it get there.** If hills block the route, the map marks where, and a button sets a cruise height that clears them when one exists.
4. **Compare weights and conditions.** Pick payload, wind, cruise height, temperature, airspeed, battery or fuel, or reserve, and see range against it. Drag on the chart to change the plan. **Save this setup** keeps it in a list, in this browser only, with every setup worked out from the same start. **Fly it** puts one on the map.
5. **Follow** puts the camera behind the aircraft. Drag to look around it, scroll to zoom. Drag along the height profile to move through the flight. Playback runs from real time to 1000×, or fits the whole flight into 10 seconds.

Two pages explain the calculation. `how-it-works.html` works through every step with the numbers from the plan on screen. `aircraft.html` covers each aircraft characteristic, what it does to range, and where its value came from. Both call the same code in `src/physics`, so they follow it when it changes.

Orange marks ground higher than cruise height. The profile strip shows real metres. On the map, ground and flight heights are both drawn 3 times taller, so clearances stay true to each other, and the aircraft is drawn far larger than life. Blue streaks drift with the wind. Motion is off when the system asks for reduced motion.

The relief map is painted in the browser from the same ground heights the route check uses. Satellite and street maps are the other two choices.

Place names are looked up with Open-Meteo's geocoding service. **Use the wind there now** asks Open-Meteo for the wind at cruise height, up to 180 m. Where only the 10 m wind is forecast, it is scaled up with the 1/7 power law. If that request fails, the wind buttons still work.

## Model

Level flight uses the parabolic polar:

- `CL = 2W / (ρ V² S)`
- `CD = CD0 + CL² / (π e AR)` with `AR = b² / S`
- `P_aero = D V`

Electric aircraft convert that power through propeller efficiency and motor/ESC efficiency, then add a hotel load. Usable battery energy is pack watt-hours times a usable fraction, with an optional cold derate below 15 °C. Pack mass is watt-hours divided by the profile specific energy (Li-ion defaults near 210–220 Wh/kg).

Fuel aircraft burn at `BSFC × shaft power`. Shaft power also carries the avionics load through a generator at 60% efficiency. Endurance uses the exact solution for an aircraft whose weight, and therefore induced drag, falls as fuel burns. Continuous shaft power available is the sea-level rating times the Gagg–Ferrar factor `(σ − 0.117) / 0.883`.

Density comes from cruise altitude. Standard atmosphere is the default; temperature and pressure can be overridden, and `ρ = p / (R T)`.

A steady wind is resolved into tailwind and crosswind on each heading:

`Vg = V_tail + sqrt(Va² − V_cross²)`

If the crosswind exceeds airspeed, that track cannot be held. One-way range is ground speed times flight time, climb and descent included. The out-and-back radius is `T / (1/Vg_out + 1/Vg_back)`; it is shortest along the wind, so that is the line drawn. Automatic speed maximises that radius, or the one-way distance on the route when a destination is set.

The range shape, the out-and-back flight, and the point-to-point answer all come from one solver, `src/physics/plan.ts`.

Climb uses the profile climb rate, or less if the spare shaft power at cruise height cannot sustain it, and adds the potential-power term `W × ROC / η_prop`. Descent uses 55% of cruise power and no gravity credit. Cruise below stall speed is refused.

Cruise height is set above the launch point. Launch and destination heights come from the ground until you type your own. A route is refused when the ground rises above the path, with a cruise height 30 m above the highest ground on the way if that works. The climb and descent only have to stay above the ground, so they can pass closer than 30 m. In range mode the shape shows energy only, and a note says how many directions have ground above cruise height.

This is a steady planning model. It does not simulate gusts, turns, icing, or voltage sag.

## Profiles

| Profile | Role |
| --- | --- |
| Skywalker X8 · Li-ion | Manufacturer span 2.12 m and area 0.80 m²; cruise 19 m/s; polar chosen so maximum L/D is about 10.5 |
| Skywalker X8 · piston | Same wing, BSFC 620 g/kWh, 750 W continuous shaft power at sea level |
| Compact 1.6 m wing · Li-ion | Smaller contrast airframe, not a specific commercial type |

X8 notes in the app cite the Skywalker technical sheet and the NTNU flight-test mass and 18 m/s cruise (Gryte; Løw-Hansen, Hann, and colleagues). Clean wind-tunnel `CD0` near 0.020 is optimistic for a camera ship; the published flight-test `CD0` of 0.058 is a maneuvering identification and is pessimistic for trimmed cruise. The default `CD0 = 0.028`, `e = 0.72` sits between those bounds. Real operators often fly equipped X8s above a 4–4.5 kg catalog weight; the advisory mass is a warning, not a hard stop.

## Add a profile

Edit `src/physics/profiles.ts` and append a `DroneProfile`. Required fields are geometry (`wingspanM`, `wingAreaM2`), polar (`cd0`, `oswald`, `clMax`), masses, and either the electric set (`batteryWh`, `batteryWhPerKg`, efficiencies, `hotelPowerW`, `maxElectricPowerW`) or the fuel set (`fuelMassKg`, `bsfcGPerKwh`, `enginePowerW`). Put the source of each number in `sources`. The aircraft picker reads that array directly.

## Aircraft models

`tools/build-aircraft.ts` builds the three models in `public/models` from their span, chord and layout. Run `npm run models` after changing a shape. They are drawn for recognition, not engineering. The `.webp` pictures in the aircraft picker are rendered from the same models. A new profile needs a `.glb` and a `.webp` named after its id.

## Limits

- Wind is steady and uniform. There is no vertical wind.
- Ground heights are sampled about every 100 m on a route and more coarsely for the range shape. They do not include buildings, trees, or masts. Land below sea level is treated as sea level.
- The path is the great-circle track, not a routed corridor.
- Envelope wedges assume the aircraft can hold each heading at the selected cruise airspeed.
- Map tiles come from OpenStreetMap and Esri, and ground heights from [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles) (Mapzen, with USGS, NOAA and other sources). They need network access. The performance math does not, but without ground heights it cannot check for hills, and the app says so.

## Moving around the map

| | Mouse or trackpad | Touch | Keyboard, with the map selected |
|---|---|---|---|
| Move | Drag | Drag | Arrow keys |
| Zoom | Scroll or pinch | Pinch | + and - |
| Turn and tilt | Shift + drag, or right-button drag | Twist to turn | Shift + arrow keys |

The map straightens to a view from above as you zoom out, and tilts again as you zoom in. The buttons on the right zoom, switch between 2D and 3D, turn north up, and show the whole plan. In the Follow view, dragging circles the aircraft.

## Putting it on a website

`npm run build` writes the whole app to `dist`. It uses relative addresses, so it works from any folder: copy everything in `dist`, including the hidden `.htaccess`, into a folder such as `public_html/dronerange`.

`public/.htaccess` applies to that folder only. It allows the map, ground height, wind and place search services, lets "Use my location" ask the visitor, and asks search engines not to list the pages.

### Publishing changes

Every change to `main` is tested and built by `.github/workflows/publish.yml`, which saves the result as a commit on the `site` branch. The website folder is a Git copy of that branch, and a webhook tells Hostinger to pull it, so the change goes live by itself. `build.txt` in the folder names the commit that is live. If a change does not arrive, deploy the repository by hand in Hostinger's Git section. Never edit files in the website folder by hand, as the next pull discards the changes.
