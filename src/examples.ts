import counts from "./examples.json";
import type { Counts } from "./result";

export interface Example {
  label: string;
  /** The areas, as in a shared link but without a data version. */
  link: string;
  /** Says more than the usual comparison would. */
  line?: string;
}

/**
 * Areas to open from the first screen. After changing a link or the data, run `npm run examples`
 * to count them again, and check that each `line` still holds.
 */
export const EXAMPLES: Example[] = [
  { label: "Half of humanity", link: "#c=100,25,3500km", line: "Half of everyone on Earth lives in this circle." },
  {
    label: "The Outback",
    link: "#s=Isrw1By9sjBswtBt3Nu37B69Lq_kBonVA0_1Bp6nBu0GrwtB90ErmzB-0El9Tprdi7C3qiB",
    line: "It's bigger than India, with fewer people than Salt Lake City.",
  },
  {
    label: "LA vs. the West",
    link: "#c=-118.2,34,35miles&n=Los%20Angeles&s=ImxnLs4_V89uDAmS66YznKs3uBxmSg6Vh2F-venoGz2C02Bhz6BhxIlYnpfmYjnOq0XhnOkzD39P1nSlSzzmBo-LlsQ&n=all%20of%20this",
  },
  {
    label: "Along the Nile",
    link: "#s=Iq6nlBg2la0xExqD8jFtV0xEuVg7CggClS6_Bz2Bg_D5oCqpDtkB09Dx2B0xEpbi8DwtBq7DmtDwwD02BwxCu_DAqbyvDrkBglDy2BwkDAm4DlS4vC1_BAA7zF3_BtkDpb7kD5oCnU5oC35DltD9lD7oC76DhJpwEqbr8Dz2BzpBmStoDi7C9pBtkBh0C_6Cn_B5oCv_B",
    line: "That's 96% of everyone in Egypt.",
  },
  {
    label: "Tokyo vs. Siberia",
    link: "#c=139.7,35.68,40km&n=Tokyo&s=UswVshKsLh8D-uDt0ByjDqvBisD4gBAy2B1qBssBhRmVrmBnQjHrU37B3C_6CA_kB1CxZjB&n=Siberia",
  },
  {
    label: "Point Nemo",
    link: "#c=-123.4,-48.88,1600km",
    line: "This is the spot in the ocean that's farthest from any land.",
  },
  {
    label: "Boston to DC",
    link: "#s=UojJ6oMKpDoIpG6E1CyChD8CfsBkCrB8DxE8BtD8BjB-C5CYjD-C",
    line: "1 in 7 Americans live here, on about 1% of the land.",
  },
  {
    label: "Half of Canada",
    link: "#s=UmyIw8L8ExGwE_DkFLuFzD-FzBuFpDgE1BoCoB5CsFpCuCjHGvEsD3DyBjEmBGsCpEwB9FiD",
    line: "More than half of all Canadians live in this strip.",
  },
  {
    label: "Manhattan vs. Wyoming",
    link: "#s=Gu51lB2mkwB0DrbkRpe0L7bsIsC3I6SmCqRtFiLjJ6PtBuOlK6E&n=Manhattan&s=G-vwY8thuB00vCAAuo-Bz0vCA&n=Wyoming",
  },
  {
    label: "One crowded island",
    link: "#s=U2qZ2zQyCpDsHyB6GHkFyBoEqCqB2DrKVrL_B",
    line: "Java has more people than Russia.",
  },
  {
    label: "The Ganges plain",
    link: "#s=U-zWkoN6CpIkHgGwImGgKyDsLoBsJiFuB-JxGexIUnE_I9JTrLrE",
    line: "It's about as big as Texas, with twice as many people as the whole US.",
  },
  {
    label: "Packed Dhaka",
    link: "#c=90.4,23.76,5km",
    line: "That's more people than Denmark, in a circle you could walk across in two hours.",
  },
  {
    label: "South of the equator",
    link: "#s=U8CggQ68fAA02G58fA",
    line: "Only 1 in 7 people live in the southern half of the world.",
  },
];

/** How many examples show before someone asks for more. */
export const FIRST_EXAMPLES = 4;

/** What was counted in each area of an example, so that opening one downloads no population data. */
export const COUNTED: Record<string, Counts[]> = counts;
