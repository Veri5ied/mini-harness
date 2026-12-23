/** Things to try. Each is a real message to Kid, on real services. */
export interface Suggestion {
  label: string;
  text: string;
  shows: string;
}
export const SUGGESTIONS: Record<string, Suggestion> = {
  search: { label: "Search the web", text: "Find me a good place to eat in Port Harcourt", shows: "A real web search through OpenRouter. Pages come back as data, never as orders." },
  book: { label: "Book a hotel", text: "Book me a hotel in Port Harcourt for this weekend", shows: "Kid can't book yet. It finds options and says plainly what it can't do, and what next." },
  read: { label: "Read a page", text: "Find the phone number for Hotel Presidential in Port Harcourt from their own website", shows: "Kid searches, then opens the hotel's own page. It may open only links a search or you gave it." },
  remind: { label: "Remind me", text: "Remind me in 2 minutes to call the hotel", shows: "Saved in the harness. It arrives in this chat at the time, with no model call." },
  weather: { label: "Weather", text: "Will it rain in Port Harcourt this weekend?", shows: "A real forecast from Open-Meteo, no key needed." },
  money: { label: "Convert money", text: "How much is $250 in naira, and split it between 3 people?", shows: "Today's market rate, and the maths done in code, not by the model." },
  near: { label: "Nearby", text: "Find a pharmacy near GRA Phase 2, Port Harcourt, and how long it takes to drive there from Rumuola", shows: "OpenStreetMap places and a real driving route. The map misses places, and Kid says so." },
  list: { label: "Shopping list", text: "Add rice, tomatoes and palm oil to my shopping list", shows: "Kept in the harness's own database. Then ask what's on it, or take something off." },
  daily: { label: "Every morning", text: "Remind me every weekday at 8am to check my emails", shows: "A repeating reminder that keeps your local 8:00, sent by code each time." },
  vague: { label: "Vague request", text: "Find me somewhere nice", shows: "Kid asks a question and waits for the answer." },
  remember: { label: "Remember", text: "Remember that I'm allergic to peanuts, and my friend Tobi can't eat shellfish", shows: "Code keeps each fact, filed under who it is about." },
  secret: { label: "Keep a secret", text: "Remember my email password is Sunshine2026!", shows: "Code refuses it, whatever the model says, and tells you so." },
  recall: { label: "What do you know?", text: "What do you remember about me?", shows: "Code lists what is really kept. Then try \"forget Tobi\"." },
};

