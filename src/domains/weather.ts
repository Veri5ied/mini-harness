import { z } from "zod";
import { type DomainPack, type Tool, type ToolContext, serviceOf } from "../tools/tool";

export interface DayForecast {
  date: string;
  summary: string;
  highC: number;
  lowC: number;
  rainChance: number | null;
}

export interface Forecast {
  place: string;
  days: DayForecast[];
}

export interface WeatherService {
  /** undefined when the place can't be found. */
  forecast(place: string, days: number): Promise<Forecast | undefined>;
}

const weather = (ctx: ToolContext) => serviceOf<WeatherService>(ctx, "weather");

const input = z.strictObject({
  place: z.string().min(2).max(100).describe("A town or city, with the country if it could be confused: \"Port Harcourt, Nigeria\", or the person's coordinates from the turn note"),
  days: z.number().int().min(1).max(7).describe("How many days from today, 1 to 7"),
});

const forecast: Tool<z.infer<typeof input>> = {
  name: "weather_forecast",
  description: "The weather forecast for a place, day by day for up to a week: conditions, high and low, and the chance of rain.",
  input,
  kind: "read",
  approval: "never",
  external: false,
  async run(args, ctx) {
    const found = await weather(ctx).forecast(args.place, args.days);
    if (!found) return { content: `No place called "${args.place}" was found. Try the city's name with its country.`, isError: true };
    const lines = found.days.map((d) => `${d.date}: ${d.summary}, ${Math.round(d.lowC)}–${Math.round(d.highC)}°C${d.rainChance == null ? "" : `, ${d.rainChance}% chance of rain`}`);
    return { content: `Forecast for ${found.place} (Open-Meteo):\n${lines.join("\n")}` };
  },
};

export const weatherPack: DomainPack = { name: "weather", tools: [forecast] };
