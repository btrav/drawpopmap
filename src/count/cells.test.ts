import { expect, test } from "vitest";
import { signedArea } from "./area";
import { readCells } from "./cells";
import { toGrid } from "./count";

const varint = (n: number): number[] => (n > 127 ? [(n % 128) + 128, ...varint(Math.floor(n / 128))] : [n]);
const pack = (...numbers: number[]) => new Uint8Array(numbers.flatMap(varint));

// The square around Nairobi's center (36.8219, -1.2921). Its corners come from pyproj.
const [ROW, COLUMN] = [91597, 217308];
const [nx, ny] = toGrid(36.8219, -1.2921);
const [tx, ty] = [Math.floor(nx / 4096), Math.floor(ny / 4096)];

test("a square lands where the projection library puts it", () => {
  const { people, corners } = readCells(pack(ROW, COLUMN, 1, 1, 0, 1234), tx, ty, 12);
  expect([...people]).toEqual([123.4]);
  const expected = [10104626.5137, 8448808.0849, 10104673.0208, 8448808.0849, 10104673.3578, 8448845.7895, 10104626.8507, 8448845.7895];
  const got = [...corners].map((v, i) => v + (i % 2 ? ty : tx) * 4096);
  got.forEach((v, i) => expect(v).toBeCloseTo(expected[i]!, 3));
  // It holds the point it was looked up from.
  expect(got[0]).toBeLessThan(nx);
  expect(got[2]).toBeGreaterThan(nx);
  expect(got[1]).toBeLessThan(ny);
  expect(got[5]).toBeGreaterThan(ny);
});

test("steps run along each row and then down, and neighbors share an edge", () => {
  // Three squares in a grid 3 wide: the first two of a row, then the one below the first.
  const { corners } = readCells(pack(ROW, COLUMN, 3, 3, 0, 1, 2, 10, 10, 10), tx, ty, 12);
  const [a, b, c] = [0, 1, 2].map((i) => [...corners.slice(i * 8, i * 8 + 8)]) as number[][];
  expect(a!.slice(2, 6)).toEqual([b![0], b![1], b![6], b![7]]);
  expect([a![6], a![7], a![4], a![5]]).toEqual([c![0], c![1], c![2], c![3]]);
});

test("a square that sticks out of its tile keeps its full size", () => {
  const { corners } = readCells(pack(ROW, COLUMN - 100, 200, 200, ...Array(200).fill(1), ...Array(200).fill(10)), tx, ty, 12);
  expect(Math.min(...corners)).toBeLessThan(0);
  const areas = Array.from({ length: 200 }, (_, i) => Math.abs(signedArea(corners.slice(i * 8, i * 8 + 8))));
  for (const area of areas) expect(area).toBeCloseTo(areas[0]!, 1);
});

test("damaged tiles are refused", () => {
  const good = pack(ROW, COLUMN, 3, 3, 0, 1, 2, 10, 1000, 10);
  for (let i = 0; i < good.length; i++) {
    expect(() => readCells(good.slice(0, i), tx, ty, 12)).toThrow("damaged");
  }
  expect(() => readCells(new Uint8Array([...good, 1]), tx, ty, 12)).toThrow("damaged");
  expect(() => readCells(new Uint8Array(40).fill(255), tx, ty, 12)).toThrow("damaged");
});
