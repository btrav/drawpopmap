"""Store each piece of a block with only as much of its outline as counting needs.

The Census draws a block with 59 corners on average. A shape's line usually misses the block, and
when it doesn't, all we need is about how much of the block is inside. So a piece becomes a
rectangle with the same middle, spread and direction, if putting its people evenly in there
instead would misplace at most OFF of them. Otherwise it keeps its outline, less the corners that
matter least, up to the same limit.

A tile is a list of whole numbers from 0 up, as varints unless it says otherwise. Pieces go along
a Z-shaped curve, so that each is close to the one before. After the number of pieces come:
  - for each piece, the step along the curve to its cell (CELL by CELL grid units) in the tile
  - for each piece, its block's population * 4 + 2 if it has an outline + 1 if the block is split
  - for each split block's piece, its share of the block's land, in 65535ths (2 bytes)
  - for each split block's piece, the step from the last one's block number (zigzag)
  - for each rectangle, 8 * log2 of its length in grid units (1 byte)
  - for each rectangle, 8 * log2 of its width (1 byte)
  - for each rectangle, its direction, in 32nds of half a turn (1 byte)
  - for each outline, how many rings it has, and how many corners are in each ring
  - for each corner, the step across from the corner before, in cells (zigzag). An outline starts
    from its piece's cell
  - for each corner, the step down
  - how many rates of growth by July 2025 the tile has, then each of them times 10,000. No rates
    means that the data has no estimate
  - for each piece, the position of its rate in that list. This is left out if there is only one
Everything is measured from the tile's top left corner. A rectangle's middle is in the middle of
its cell. A corner is half a grid unit before that, because the cell stands for whole numbers of
grid units, such as 0 and 1. Leaving that out would move every outline the same way.

This is compiled with Numba, because it has 400 million corners to look at.
"""

import heapq
import math

import numpy as np
from numba import njit

from common import TILE_SIZE

OFF = 3  # Most people to put on the wrong side of a line through any one block.
CELL = 2  # Grid units, up to 5 meters.
SHARES = 65535


@njit(cache=True)
def read_rings(data, start, end):
    """Read the polygon commands of a Mapbox Vector Tile. Gives corners and where rings end."""
    at, x, y = start, 0, 0
    corners, ends = [], []
    while at < end:
        # A command, or the first number of a pair of steps.
        value, scale = 0, 0
        while True:
            byte = data[at]
            at += 1
            value |= int(byte & 127) << scale
            scale += 7
            if byte < 128:
                break
        if value & 7 == 7:
            ends.append(len(corners))
            continue
        for _ in range(value >> 3):
            for axis in range(2):
                step, scale = 0, 0
                while True:
                    byte = data[at]
                    at += 1
                    step |= int(byte & 127) << scale
                    scale += 7
                    if byte < 128:
                        break
                step = (step >> 1) ^ -(step & 1)
                if axis:
                    y += step
                else:
                    x += step
            corners.append((float(x), float(y)))
    return corners, ends


@njit(cache=True)
def moments(corners, ends):
    """Area, middle, and the size and direction of the rectangle with the same spread."""
    ox, oy = corners[0]
    area = mx = my = xx = yy = xy = 0.0
    first = 0
    for end in ends:
        for i in range(first, end):
            j = i + 1 if i + 1 < end else first
            ax, ay = corners[i][0] - ox, corners[i][1] - oy
            bx, by = corners[j][0] - ox, corners[j][1] - oy
            c = ax * by - bx * ay
            area += c
            mx += (ax + bx) * c
            my += (ay + by) * c
            xx += (ax * ax + ax * bx + bx * bx) * c
            yy += (ay * ay + ay * by + by * by) * c
            xy += (ax * by + 2 * ax * ay + 2 * bx * by + bx * ay) * c
        first = end
    area /= 2
    mx, my = mx / (6 * area), my / (6 * area)
    xx, yy = xx / (12 * area) - mx * mx, yy / (12 * area) - my * my
    xy = xy / (24 * area) - mx * my
    half, apart = (xx + yy) / 2, math.hypot((xx - yy) / 2, xy)
    length = math.sqrt(max(0.0, 12 * (half + apart)))
    width = math.sqrt(max(0.0, 12 * (half - apart)))
    return abs(area), mx + ox, my + oy, length, width, math.atan2(2 * xy, xx - yy) / 2


@njit(cache=True)
def area_in_rectangle(corners, ends, cx, cy, length, width, angle):
    """How much of the rings is inside a rectangle."""
    cos, sin = math.cos(angle), math.sin(angle)
    total, first = 0.0, 0
    for end in ends:
        ring = [
            ((x - cx) * cos + (y - cy) * sin, (y - cy) * cos - (x - cx) * sin)
            for x, y in corners[first:end]
        ]
        first = end
        for axis, limit, side in (
            (0, length / 2, 1), (0, -length / 2, -1), (1, width / 2, 1), (1, -width / 2, -1),
        ):  # fmt: skip
            cut = [(0.0, 0.0) for _ in range(0)]
            for i in range(len(ring)):
                a, b = ring[i - 1], ring[i]
                da, db = (a[axis] - limit) * side, (b[axis] - limit) * side
                if (da > 0) != (db > 0):
                    t = da / (da - db)
                    cut.append((a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))
                if db <= 0:
                    cut.append(b)
            ring = cut
        for i in range(len(ring)):
            total += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1]
    return abs(total) / 2


@njit(cache=True)
def triangle(a, b, c):
    return abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2


@njit(cache=True)
def simplify(corners, ends, budget):
    """Drop the corners that change the least area first, until that adds up to the budget."""
    n = len(corners)
    before, after = np.arange(n) - 1, np.arange(n) + 1
    ring, left = np.zeros(n, np.int64), np.zeros(len(ends), np.int64)
    first = 0
    for r, end in enumerate(ends):
        before[first], after[end - 1] = end - 1, first
        ring[first:end], left[r] = r, end - first
        first = end
    kept, turn = np.ones(n, np.bool_), np.zeros(n, np.int64)
    heap = [(triangle(corners[before[i]], corners[i], corners[after[i]]), i, 0) for i in range(n)]
    heapq.heapify(heap)
    used = 0.0
    while heap:
        area, i, when = heapq.heappop(heap)
        r = ring[i]
        if not kept[i] or when != turn[i]:
            continue
        if used + area > budget:
            break
        if left[r] <= 3:
            if r == 0:
                continue  # Never drop the whole piece.
            used += area
            left[r] = 0
            kept[ring == r] = False
            continue
        used += area
        kept[i] = False
        left[r] -= 1
        p, q = before[i], after[i]
        after[p], before[q] = q, p
        for j in (p, q):
            turn[j] += 1
            corner = triangle(corners[before[j]], corners[j], corners[after[j]])
            heapq.heappush(heap, (corner, j, turn[j]))
    return kept


@njit(cache=True)
def to_cells(corners, ends, kept):
    """Round corners to cells. Drops repeated corners, and rings that lose all their area."""
    cells, sizes = [(0, 0) for _ in range(0)], [0 for _ in range(0)]
    first, whole = 0, 0
    for end in ends:
        ring = [(0, 0) for _ in range(0)]
        for i in range(first, end):
            if kept[i]:
                cell = (int(corners[i][0] // CELL), int(corners[i][1] // CELL))
                if not ring or ring[-1] != cell:
                    ring.append(cell)
        first = end
        while len(ring) > 1 and ring[0] == ring[-1]:
            ring.pop()
        area = 0
        for i in range(len(ring)):
            area += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1]
        if len(ring) >= 3 and area != 0:
            cells.extend(ring)
            sizes.append(len(ring))
            whole += area
    if whole <= 0:  # Only holes are left, or they are bigger than the rest.
        cells.clear()
        sizes.clear()
    return cells, sizes


@njit(cache=True)
def curve(x, y):
    """Position along the Z-shaped curve: the bits of x and y by turns."""
    place = 0
    for bit in range(11):
        place |= (x >> bit & 1) << 2 * bit | (y >> bit & 1) << 2 * bit + 1
    return place


@njit(cache=True)
def put(out, n):
    while n > 127:
        out.append(np.uint8(n & 127 | 128))
        n >>= 7
    out.append(np.uint8(n))


@njit(cache=True)
def zigzag(n):
    return -2 * n - 1 if n < 0 else 2 * n


@njit(cache=True)
def log_size(size):
    return min(255, round(8 * math.log2(max(1.0, size))))


@njit(cache=True)
def nothing():
    return [np.uint8(0) for _ in range(0)]


@njit(cache=True)
def encode_tile(data, starts, sizes, population, shares, numbers, growth):
    """Pieces in one tile: outlines in `data`, and block numbers where shares are below SHARES.

    Growth is times 10,000, or below 0 everywhere if there is no estimate.
    """
    n = len(starts)
    places, middles, codes = np.zeros(n, np.int64), np.zeros((n, 2), np.int64), np.zeros((n, 3), np.uint8)
    # Every outline's cells and ring sizes, one after another, and where each piece's end.
    cells, rings = [(0, 0) for _ in range(0)], [0 for _ in range(0)]
    cells_end, rings_end = np.zeros(n + 1, np.int64), np.zeros(n + 1, np.int64)
    for i in range(n):
        corners, ends = read_rings(data, starts[i], starts[i] + sizes[i])
        area, x, y, length, width, angle = moments(corners, ends)
        last = TILE_SIZE // CELL - 1
        cx, cy = min(last, max(0, int(x // CELL))), min(last, max(0, int(y // CELL)))
        code = (log_size(length), log_size(width), round(angle / math.pi * 32) % 32)
        people = population[i] * shares[i] / SHARES
        if people > OFF:
            inside = area_in_rectangle(
                corners, ends, (cx + 0.5) * CELL, (cy + 0.5) * CELL,
                2 ** (code[0] / 8), 2 ** (code[1] / 8), code[2] * math.pi / 32,
            )  # fmt: skip
            if people * (1 - inside / area) > OFF:
                kept = simplify(corners, ends, area * OFF / people)
                more_cells, more_rings = to_cells(corners, ends, kept)
                cells.extend(more_cells)
                rings.extend(more_rings)
        places[i] = curve(cx, cy)
        middles[i, 0], middles[i, 1] = cx, cy
        codes[i, 0], codes[i, 1], codes[i, 2] = code
        cells_end[i + 1], rings_end[i + 1] = len(cells), len(rings)

    order = np.argsort(places, kind="mergesort")
    steps, people_out, share_out, number_out = nothing(), nothing(), nothing(), nothing()
    lengths, widths, turns, counts = nothing(), nothing(), nothing(), nothing()
    across, down = nothing(), nothing()
    place = number = 0
    for i in order:
        put(steps, places[i] - place)
        place = places[i]
        outline = rings_end[i + 1] > rings_end[i]
        split = shares[i] < SHARES
        put(people_out, population[i] * 4 + (2 if outline else 0) + (1 if split else 0))
        if split:
            share_out.append(np.uint8(shares[i] & 255))
            share_out.append(np.uint8(shares[i] >> 8))
            put(number_out, zigzag(numbers[i] - number))
            number = numbers[i]
        if not outline:
            lengths.append(codes[i, 0])
            widths.append(codes[i, 1])
            turns.append(codes[i, 2])
            continue
        put(counts, rings_end[i + 1] - rings_end[i])
        for r in range(rings_end[i], rings_end[i + 1]):
            put(counts, rings[r])
        x, y = middles[i]
        for c in range(cells_end[i], cells_end[i + 1]):
            cell = cells[c]
            put(across, zigzag(cell[0] - x))
            put(down, zigzag(cell[1] - y))
            x, y = cell
    out = nothing()
    put(out, n)
    for part in (steps, people_out, share_out, number_out, lengths, widths, turns, counts, across, down):
        out.extend(part)
    rates = np.unique(growth) if growth[0] >= 0 else growth[:0]
    put(out, len(rates))
    for rate in rates:
        put(out, rate)
    if len(rates) > 1:
        for i in order:
            put(out, np.searchsorted(rates, growth[i]))
    return np.array(out, np.uint8)


def whole_shares(share, block):
    """Shares as whole numbers of 65535ths, that still add up to exactly 1 for each block."""
    order = np.argsort(block, kind="stable")
    ends = np.flatnonzero(np.diff(block[order], append=-1))
    first = np.concatenate([[0], ends[:-1] + 1])
    count = ends - first + 1
    group = np.repeat(np.arange(len(ends)), count)
    share = share[order]
    share = share / np.add.reduceat(share, first)[group]
    exact = share * (SHARES - count[group]) + 1  # At least 1 each, so that no piece vanishes.
    whole = np.floor(exact).astype(np.int64)
    missing = SHARES - np.add.reduceat(whole, first)
    # Hand out what rounding down lost, to the pieces that lost the most.
    by_loss = np.lexsort((whole - exact, group))
    rank = np.empty(len(share), np.int64)
    rank[by_loss] = np.arange(len(share)) - first[group]
    whole += rank < missing[group]
    assert np.all(np.add.reduceat(whole, first) == SHARES)
    result = np.empty_like(whole)
    result[order] = whole
    return result
