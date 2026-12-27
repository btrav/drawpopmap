import type { Point } from "./circle";
import { unzip } from "./count/bytes";

/** What public/search.bin holds. Places go from the most people to the fewest. */
export interface PlaceList {
  names: string[];
  /** Two letters for each place. */
  countries: string;
  /** Two letters for each place in the US, with commas between all of them. */
  states: string;
  /** In hundredths of a degree. */
  lng: number[];
  lat: number[];
  /** How many places have a million people, and how many have 100,000. */
  sizes: [number, number];
  /** Countries and US states. */
  areas: [name: string, west: number, east: number, south: number, north: number, code: string][];
  stateNames: Record<string, string>;
}

export interface Match {
  name: string;
  /** The state or country it is in. */
  region: string;
  /** The code of a country or US state. See pick.ts. */
  place?: string;
  /** Where to look: a box, or a point and how many km around it. */
  view: { box: [west: number, south: number, east: number, north: number] } | { center: Point; km: number };
}

const PLAIN: Record<string, string> = { ł: "l", ø: "o", đ: "d", ð: "d", ı: "i", ß: "ss", æ: "ae", œ: "oe", þ: "th" };

/** Text without accents, capitals and punctuation, so that "sao paulo" finds São Paulo. */
export const simplify = (text: string) =>
  text
    .normalize("NFD")
    .toLowerCase()
    .replace(/[łøđðıßæœþ]/g, (letter) => PLAIN[letter]!)
    .replace(/[\p{M}'’ʻ‘`.]/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Make a function that finds the best few matches for what someone typed. */
export function makeSearch(list: PlaceList): (typed: string) => Match[] {
  const country = new Intl.DisplayNames(["en"], { type: "region" });
  const regions: Record<string, string> = {};
  const states = list.states.split(",");
  const names = list.names.map(simplify);
  const areas = list.areas.map(([name]) => simplify(name));

  const regionOf = (i: number) => {
    const code = list.countries.slice(2 * i, 2 * i + 2);
    return states[i] ? (list.stateNames[states[i]!] ?? states[i]!) : (regions[code] ??= country.of(code) ?? code);
  };
  const toMatch = (i: number): Match => ({
    name: list.names[i]!,
    region: regionOf(i),
    view: { center: [list.lng[i]! / 100, list.lat[i]! / 100], km: i < list.sizes[0] ? 25 : i < list.sizes[1] ? 12 : 5 },
  });
  /** Whether what follows a name says where it is: "co" or "col" for Denver. */
  const isRegion = (i: number, typed: string) =>
    states[i]?.toLowerCase() === typed ||
    simplify(regionOf(i)).startsWith(typed) ||
    (!!states[i] && ["usa", "us", "united states"].includes(typed));

  return (typed) => {
    const text = simplify(typed);
    if (!text) return [];
    const [whole, starts, inside]: [Match[], Match[], Match[]] = [[], [], []];
    list.areas.forEach(([name, west, east, south, north, place], i) => {
      if (!areas[i]!.startsWith(text)) return;
      const match = { name, region: "", place, view: { box: [west, south, east, north] } } satisfies Match;
      (areas[i] === text ? whole : starts).push(match);
    });
    for (let i = 0; i < names.length && starts.length < MOST; i++) {
      const name = names[i]!;
      if (name.startsWith(text)) starts.push(toMatch(i));
      else if (text.startsWith(`${name} `) && isRegion(i, text.slice(name.length + 1))) whole.push(toMatch(i));
      else if (inside.length < MOST && name.includes(` ${text}`)) inside.push(toMatch(i));
    }
    return [...whole, ...starts, ...inside].slice(0, MOST);
  };
}

const MOST = 5;

let loading: Promise<(typed: string) => Match[]> | undefined;

/** Load the list, once. */
export function loadPlaces(): Promise<(typed: string) => Match[]> {
  loading ??= fetch(`${import.meta.env.BASE_URL}search.bin`)
    .then(async (response) => {
      if (!response.ok) throw new Error(`The list of places didn't load: ${response.status}`);
      const bytes = await unzip(new Uint8Array(await response.arrayBuffer()), "The list of places");
      return makeSearch(JSON.parse(new TextDecoder().decode(bytes)) as PlaceList);
    })
    .catch((error: unknown) => {
      loading = undefined; // Let them try again.
      throw error;
    });
  return loading;
}
