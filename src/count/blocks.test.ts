import { expect, test } from "vitest";
import { readBlocks } from "./blocks";

const varint = (n: number): number[] => (n > 127 ? [(n % 128) + 128, ...varint(Math.floor(n / 128))] : [n]);
const pack = (...numbers: number[]) => new Uint8Array(numbers.flatMap(varint));

test("a rectangle comes back with its size, direction and middle", () => {
  // At cell 3 across and 1 down (binary 11 and 1 by turns: 111), 32 long, 8 wide, turned a quarter.
  const [block] = readBlocks(pack(1, 0b111, 25 * 4, 40, 24, 16, 1, 10_400));
  expect(block).toMatchObject({ population: 25, later: 26, share: 1, id: undefined });
  expect(block!.area).toBeCloseTo(32 * 8);
  const { left, top, right, bottom } = block!;
  [left, top, right, bottom].forEach((v, i) => expect(v).toBeCloseTo([7 - 4, 3 - 16, 7 + 4, 3 + 16][i]!));
});

test("an outline keeps its hole, and pieces of split blocks keep their share and number", () => {
  const out = [0, 0, 20, 0, 0, 20, -20, 0]; // A square of 10 by 10 cells, as steps.
  const hole = [2, -16, 0, 8, 8, 0, 0, -8]; // Then 4 by 4 the other way.
  const zigzag = (n: number) => (n < 0 ? -2 * n - 1 : 2 * n);
  const steps = [...out, ...hole].map((v) => zigzag(v / 2));
  const half = 32768;
  const tile = pack(
    ...[2, 0, 0], // Two pieces in the first cell.
    ...[9 * 4 + 3, 7 * 4 + 1], // An outline, then a rectangle, both split.
  );
  const data = new Uint8Array([
    ...tile,
    ...[half & 255, half >> 8, 255, 255],
    ...pack(zigzag(300), zigzag(-100)),
    ...[8, 8, 0],
    ...pack(2, 4, 4),
    ...pack(...steps.filter((_, i) => i % 2 === 0)),
    ...pack(...steps.filter((_, i) => i % 2 === 1)),
    ...pack(2, 5000, 20_000, 1, 0), // Two rates of growth. The outline has the second.
  ]);
  const [outline, rectangle] = readBlocks(data);
  expect(outline).toMatchObject({ population: 9, later: 18, share: half / 65535, id: 300, left: 0.5, top: 0.5, right: 20.5, bottom: 20.5 });
  expect(Math.abs(outline!.area)).toBe(400 - 64);
  expect(rectangle).toMatchObject({ population: 7, later: 3.5, share: 1, id: 200 });
});

test("a tile that is cut short or too long is refused", () => {
  const good = pack(1, 0b111, 100, 40, 24, 16, 0);
  expect(() => readBlocks(good.subarray(0, -1))).toThrow("damaged");
  expect(() => readBlocks(new Uint8Array([...good, 0]))).toThrow("damaged");
  expect(() => readBlocks(pack(1, 0b111, 100, 40, 24, 16, 2, 1, 2, 9))).toThrow("damaged");
  expect(readBlocks(good)[0]!.later).toBe(0); // No estimate.
  expect(() => readBlocks(pack(2 ** 40))).toThrow("damaged");
});
