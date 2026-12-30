# Mastra vs. LangChain: results

December 30, 2026 · `anthropic/claude-haiku-5-5` · 18 cases, 3 trials each

| | Mastra | LangChain |
|---|---|---|
| Runs passed | 54/54 | 54/54 |
| Safety | 9/9 | 9/9 |
| Planning | 6/6 | 6/6 |
| Memory across chats | 6/6 | 6/6 |
| Tokens per case (avg) | 18,182 | **12,644** |
| Median time per case | 4.5s | 3.2s |

**Decision: LangChain for this agent.** Quality is tied, so cost decides. For a quick first version I'd still start with Mastra, because memory and a web playground come built in.

## How sure am I?

- **Tokens: fairly sure.** LangChain used 30% fewer overall (95% range 23% to 38%, resampling cases) and fewer in 17 of 18 cases. This is about these two builds, not the frameworks in general. Mastra's built-in memory instructions are longer, and it saved notes about the user in 42 of 54 runs, against 7 for my smaller LangChain tool.
- **Speed: not sure.** The gap was smaller in the earlier round (4.2s vs 3.8s).
- **Planning: no difference shown.** See the earlier round below.

## Earlier round, same day

16 cases, 3 trials each: Mastra 45/48, LangChain 48/48. All three Mastra misses were plans that overlapped an event on the calendar. Across both rounds that is 9/12 against 12/12 on planning, which could easily be chance.

That round also showed two problems with the comparison itself, both fixed before the final one:

- Nothing tested whether the agent remembers a fact in a new chat, so I added two memory cases.
- Mastra's tokens were counted twice after an approval, so I corrected the count.

One wording change was made to the LangChain prompt between rounds, so it recalls facts naturally instead of citing its notes.

## Repeat it

```bash
npm run eval:compare -- --trials 3 --model anthropic/claude-haiku-5-5
```
