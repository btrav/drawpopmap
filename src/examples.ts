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
];

/** What was counted in each area of an example, so that opening one downloads no population data. */
export const COUNTED: Record<string, Counts[]> = counts;
