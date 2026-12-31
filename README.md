# Wing Range

Single-page planner for fixed-wing drone range and reachability. The map shows a one-way envelope and an out-and-back radius; point-to-point mode checks whether a destination is inside the reserve-limited reach.

The client is Vite and TypeScript, the same front-end toolchain as the ORBITAL web package. The globe is Cesium, as in that client. Calculations run in the browser. Physics lives in `src/physics` and does not import UI or map code.

The first screen is intentionally small: pick a drone, set payload and wind, and read how far it can fly. Aircraft numbers, cruise settings, and atmosphere overrides sit in the Aircraft details, Flight details, and Weather and height menus.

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

1. **How far.** Click the globe to place a launch point. The colored shape is one-way ground range after the reserve. A sample path climbs, flies out and back, and sinks again. **Fly the path** moves the drone along that profile.
2. **Can it get there.** Click the globe to place a destination. The 3D line climbs to cruise height, cruises, and sinks to the destination. Green means the leg fits inside the reserve. Red means it falls short.
3. Change payload or wind on the main panel. Open a details menu for battery, drag, speed, reserve, or air density. The answer updates immediately.

The altitude chart shows real metres. Globe heights are drawn taller than life so a 100 m climb is visible. Street and satellite imagery are toggles. **Use current wind** asks Open-Meteo for the 10 m wind at the launch point. If that request fails, the wind buttons still work.

## Model

Level flight uses the parabolic polar:

- `CL = 2W / (ρ V² S)`
- `CD = CD0 + CL² / (π e AR)` with `AR = b² / S`
- `P_aero = D V`

Electric aircraft convert that power through propeller efficiency and motor/ESC efficiency, then add a hotel load. Usable battery energy is pack watt-hours times a usable fraction, with an optional cold derate below 15 °C. Pack mass is watt-hours divided by the profile specific energy (Li-ion defaults near 210–220 Wh/kg).

Fuel aircraft burn at `BSFC × shaft power`. Endurance is integrated in steps so weight, and therefore induced drag, falls as fuel burns. Continuous shaft power available is the sea-level rating times the Gagg–Ferrar factor `(σ − 0.117) / 0.883`.

Density comes from cruise altitude. Standard atmosphere is the default; temperature and pressure can be overridden, and `ρ = p / (R T)`.

A steady wind is resolved into tailwind and crosswind on each heading:

`Vg = V_tail + sqrt(Va² − V_cross²)`

If the crosswind exceeds airspeed, that track cannot be held. One-way range is ground speed times cruise time after the climb. The out-and-back radius is `T / (1/Vg_out + 1/Vg_back)`.

Climb uses the selected climb rate and adds the potential-power term `W × ROC / η_prop`. Descent uses 55% of cruise power and no gravity credit.

This is a steady planning model. It does not simulate gusts, turns, icing, or voltage sag.

## Profiles

| Profile | Role |
| --- | --- |
| Skywalker X8 · Li-ion | Manufacturer span 2.12 m and area 0.80 m²; cruise 19 m/s; polar chosen so maximum L/D is about 10.5 |
| Skywalker X8 · piston | Same wing, BSFC 620 g/kWh, 750 W continuous shaft power at sea level |
| Compact 1.6 m wing · Li-ion | Smaller contrast airframe, not a specific commercial type |

X8 notes in the app cite the Skywalker technical sheet and the NTNU flight-test mass and 18 m/s cruise (Gryte; Løw-Hansen, Hann, and colleagues). Clean wind-tunnel `CD0` near 0.020 is optimistic for a camera ship; the published flight-test `CD0` of 0.058 is a maneuvering identification and is pessimistic for trimmed cruise. The default `CD0 = 0.028`, `e = 0.72` sits between those bounds. Real operators often fly equipped X8s above a 4–4.5 kg catalog weight; the advisory mass is a warning, not a hard stop.

## Add a profile

Edit `src/physics/profiles.ts` and append a `DroneProfile`. Required fields are geometry (`wingspanM`, `wingAreaM2`), polar (`cd0`, `oswald`, `clMax`), masses, and either the electric set (`batteryWh`, `batteryWhPerKg`, efficiencies, `hotelPowerW`, `maxElectricPowerW`) or the fuel set (`fuelMassKg`, `bsfcGPerKwh`, `enginePowerW`). Put the source of each number in `sources`. The profile dropdown reads that array directly.

## Limits

- Wind is steady and uniform. There is no vertical wind and no terrain masking.
- The path is the great-circle track, not a routed corridor.
- Envelope wedges assume the aircraft can hold each heading at the selected cruise airspeed.
- Map tiles come from OpenStreetMap and Esri and need network access. The performance math does not.
