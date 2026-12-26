export type Theme = {
  id: string;
  name: string;
  colorScheme: "dark" | "light";
  logo: string;
  banner: {
    description: string;
    draw: (context: CanvasRenderingContext2D, width: number, height: number) => void;
  };
};
