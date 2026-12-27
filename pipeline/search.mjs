/**
 * Make public/search.bin, the list behind the place search.
 *
 * The places are from GeoNames (https://www.geonames.org, CC BY 4.0), by way of the package
 * all-the-cities. Run it from the project folder:
 *
 *   npm install --no-save all-the-cities && node pipeline/search.mjs
 *
 * Then run pipeline/pick.py, which adds the regions of other countries. See src/search.ts for what is in
 * the file.
 */
import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import cities from "all-the-cities";

const [FEWEST, FEWEST_US] = [5000, 1000];
const STATES =
  "AL Alabama,AK Alaska,AZ Arizona,AR Arkansas,CA California,CO Colorado,CT Connecticut,DE Delaware,DC District of Columbia,FL Florida,GA Georgia,HI Hawaii,ID Idaho,IL Illinois,IN Indiana,IA Iowa,KS Kansas,KY Kentucky,LA Louisiana,ME Maine,MD Maryland,MA Massachusetts,MI Michigan,MN Minnesota,MS Mississippi,MO Missouri,MT Montana,NE Nebraska,NV Nevada,NH New Hampshire,NJ New Jersey,NM New Mexico,NY New York,NC North Carolina,ND North Dakota,OH Ohio,OK Oklahoma,OR Oregon,PA Pennsylvania,RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,TX Texas,UT Utah,VT Vermont,VA Virginia,WA Washington,WV West Virginia,WI Wisconsin,WY Wyoming"
    .split(",")
    .map((state) => [state.slice(0, 2), state.slice(3)]);

const places = cities
  // PPLX is a part of a city, and the others are gone.
  .filter(({ featureCode }) => !["PPLX", "PPLQ", "PPLH", "PPLW", "PPLCH"].includes(featureCode))
  .filter(({ population, country, featureCode }) => population >= (country === "US" ? FEWEST_US : FEWEST) || featureCode === "PPLC")
  .sort((a, b) => b.population - a.population);

/** The box that nearly all people of a country or state live in, without its far islands. */
function boxOf(inside) {
  const total = inside.reduce((sum, { population }) => sum + population, 0);
  return [0, 1].flatMap((axis) => {
    const sorted = inside.map(({ loc, population }) => [loc.coordinates[axis], population]).sort((a, b) => a[0] - b[0]);
    let sum = 0;
    const low = sorted.find(([, population]) => (sum += population) >= total * 0.01) ?? sorted[0];
    sum = 0;
    const high = sorted.findLast(([, population]) => (sum += population) >= total * 0.01) ?? sorted.at(-1);
    return [low[0], high[0]].map((degrees) => Math.round(degrees * 100) / 100);
  });
}

const names = new Intl.DisplayNames(["en"], { type: "region" });
const countries = [...new Set(places.map(({ country }) => country))].map((code) => [
  names.of(code),
  ...boxOf(places.filter(({ country }) => country === code)),
  code,
]);
const states = STATES.map(([code, name]) => [
  name,
  ...boxOf(places.filter(({ country, adminCode }) => country === "US" && adminCode === code)),
  `US-${code}`,
]);
const count = (least) => places.filter(({ population }) => population >= least).length;
const hundredths = (axis) => places.map(({ loc }) => Math.round(loc.coordinates[axis] * 100));

const data = gzipSync(
  JSON.stringify({
    names: places.map(({ name }) => name),
    countries: places.map(({ country }) => country).join(""),
    states: places.map(({ country, adminCode }) => (country === "US" ? adminCode : "")).join(","),
    lng: hundredths(0),
    lat: hundredths(1),
    sizes: [count(1_000_000), count(100_000)],
    areas: [...countries, ...states],
    regions: [],
    stateNames: Object.fromEntries(STATES),
  }),
  { level: 9 },
);
writeFileSync("public/search.bin", data);
console.log(`${places.length} places, ${countries.length} countries, ${Math.round(data.length / 1000)} kB`);
