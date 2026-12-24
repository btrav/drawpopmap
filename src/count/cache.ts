import type { LoadTile } from "./count";

/** Keeps the tiles used most recently in memory, including ones still on their way. */
export class TileCache {
  /** Oldest first, because a Map remembers the order in which things were added. */
  private readonly tiles = new Map<string, ReturnType<LoadTile>>();

  constructor(
    private readonly loadTile: LoadTile,
    private readonly limit: number,
  ) {}

  has(x: number, y: number): boolean {
    return this.tiles.has(`${x}/${y}`);
  }

  get(x: number, y: number): ReturnType<LoadTile> {
    const key = `${x}/${y}`;
    let tile = this.tiles.get(key);
    this.tiles.delete(key);
    if (!tile) {
      const started = this.loadTile(x, y);
      // Forget a failed download, so that the next shape tries again.
      started.catch(() => {
        if (this.tiles.get(key) === started) this.tiles.delete(key);
      });
      tile = started;
    }
    this.tiles.set(key, tile);
    if (this.tiles.size > this.limit) this.tiles.delete(this.tiles.keys().next().value!);
    return tile;
  }
}
