// LLM integration over plain REST (Anthropic Messages API). The LLM never computes numbers:
// callers pass in deterministic facts and ask for an explanation. If no API key is configured,
// or the provider fails, callers get a clear AppError and the rest of the app keeps working.
import { AppError } from '../validation.js';

const API_URL = 'https://api.anthropic.com/v1/messages';

const GUARDRAILS = `You are the mentor inside TradeLab, a paper-trading platform for learning. All prices are simulated.
Rules:
- Use ONLY numbers given to you in the input. Never invent prices, returns, statistics or market events.
- This is education, not financial advice. Never tell the user to buy or sell a real security.
- Do not speculate about the user's emotions or psychology; talk about observable trading behaviour.
- Write plain text. Use short paragraphs and "-" bullet lists. No markdown headings, tables or bold.`;

export function createAIClient({ apiKey, model, timeoutMs = 30_000, fetchImpl = globalThis.fetch, logger = console }) {
  async function complete({ system, messages, maxTokens = 1200 }) {
    if (!apiKey) {
      throw new AppError(503, 'AI_UNAVAILABLE', 'AI features are not configured on this server (ANTHROPIC_API_KEY is missing). All calculations still work.');
    }
    let res;
    try {
      res = await fetchImpl(API_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model, max_tokens: maxTokens, system: `${GUARDRAILS}\n\n${system}`, messages }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      logger.error(`[ai] request failed: ${err.name}`);
      throw new AppError(503, 'AI_UNAVAILABLE', 'The AI service did not respond. Please try again shortly.');
    }
    if (!res.ok) {
      logger.error(`[ai] provider returned HTTP ${res.status}`);
      throw new AppError(502, 'AI_ERROR', 'The AI service returned an error. Please try again shortly.');
    }
    const data = await res.json().catch(() => null);
    const text = data?.content?.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    if (!text) throw new AppError(502, 'AI_ERROR', 'The AI service returned an empty response.');
    return text;
  }

  // Asks for a JSON object and validates that the expected keys exist.
  async function completeJSON({ system, input, keys, maxTokens }) {
    const text = await complete({
      system: `${system}\nRespond with a single JSON object only, no prose before or after it. Required keys: ${keys.join(', ')}.`,
      messages: [{ role: 'user', content: JSON.stringify(input) }],
      maxTokens,
    });
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    let parsed;
    try {
      parsed = JSON.parse(text.slice(start, end + 1));
    } catch {
      throw new AppError(502, 'AI_BAD_OUTPUT', 'The AI response could not be read. Please try again.');
    }
    const missing = keys.filter((k) => !(k in parsed));
    if (missing.length) throw new AppError(502, 'AI_BAD_OUTPUT', 'The AI response was incomplete. Please try again.');
    return parsed;
  }

  return { available: Boolean(apiKey), model, complete, completeJSON };
}

// ---------- prompts ----------

export const prompts = {
  mentor: (level) => `Teach stock-market concepts to a ${level} learner. Topics include candlestick patterns, support and resistance,
moving averages, RSI, MACD, Bollinger Bands, breakouts, risk management, stop-losses, position sizing,
risk-reward ratios and diversification. Adapt depth to the learner's level: beginners get plain language and
everyday analogies; advanced learners get formulas and edge cases. Give a small numeric example where useful
(clearly hypothetical). End most answers with one follow-up question to check understanding. If the user asks
for a quiz, ask 3 multiple-choice questions one at a time and grade each answer before moving on.`,

  tradeReview: `Review one closed simulated trade. The input contains deterministic facts and rule-based notes.
Return JSON with keys: summary (string), wentWell (array of strings), improve (array of strings),
positionSizing (string), riskReward (string), concepts (array of strings), lessons (array of strings).
If a fact is null, say it was not recorded rather than guessing.`,

  mistakes: `Explain behavioural trading patterns that were detected by rule-based analysis of the user's simulated trades.
The input lists each pattern with its evidence. For each pattern explain why it matters and one concrete practice
to try. Do not add patterns that are not in the input. Keep it under 300 words.`,

  backtest: `Explain a historical backtest of a technical strategy on SIMULATED price data. Cover: how the strategy works,
why it produced the signals listed, how it compared with buy-and-hold, its weaknesses, and which market conditions
(trending vs ranging, high vs low volatility) help or hurt it. State clearly that past simulated results do not
predict future performance. Keep it under 350 words.`,

  scenario: `Explain the result of a hypothetical scenario calculation. Describe what the numbers mean in plain
language and what the learner should take away. Make clear this is a hypothetical calculation, not a forecast.
Keep it under 250 words.`,
};
