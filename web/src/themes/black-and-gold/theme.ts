import type { Theme } from "../types.ts";
import logo from "./logo.svg";
import { drawPittsburghSkyline } from "./banner.ts";

export const blackAndGold = {
  id: "black-and-gold",
  name: "Black & Gold",
  colorScheme: "dark",
  logo,
  banner: {
    description: "Pixel-art sunrise over the Pittsburgh skyline and the Allegheny River",
    draw: drawPittsburghSkyline,
  },
} satisfies Theme;
