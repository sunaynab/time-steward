// Lets a scripted AI SDK mock model drive the LangChain agent, so both versions of
// Time Steward are tested with the exact same scripts and no API key.
import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";

type Mock = { doGenerate: (opts: any) => PromiseLike<any> };

export class ScriptedChat extends BaseChatModel {
  constructor(private mock: Mock, private tools: string[] = []) {
    super({});
  }
  _llmType() {
    return "scripted";
  }
  override bindTools(tools: any[]) {
    return new ScriptedChat(this.mock, tools.map((t) => t.name)) as any;
  }
  async _generate(messages: BaseMessage[]) {
    const role = { human: "user", ai: "assistant", tool: "tool", system: "system" } as Record<string, string>;
    const step = await this.mock.doGenerate({
      prompt: messages.map((m) => ({ role: role[m.type], content: [{ type: "text", text: m.text }] })),
      tools: this.tools.map((name) => ({ name })),
    });
    const text = step.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
    const input = step.usage.inputTokens.total, output = step.usage.outputTokens.total;
    const message = new AIMessage({
      content: text,
      tool_calls: step.content
        .filter((c: any) => c.type === "tool-call")
        .map((c: any) => ({ id: c.toolCallId, name: c.toolName, args: JSON.parse(c.input), type: "tool_call" as const })),
      usage_metadata: { input_tokens: input, output_tokens: output, total_tokens: input + output },
    });
    return { generations: [{ text, message }] };
  }
}
