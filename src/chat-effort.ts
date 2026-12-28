import type { Progress, Turn } from "../shared/contracts/chat.ts";

const deepTask = /\b(?:think (?:harder|deeply)|reason carefully|step.by.step|root cause|trade.?offs?|prove|debug|optimi[sz]e|constraints?|uninterrupted|counterexample|critical path)\b/i;
const synthesis = /\b(?:compare|reconcile|prioriti[sz]e|analy[sz]e|evaluate|design|plan|schedule|audit|derive)\b/i;
const simple = /^(?:(?:please|can you|could you)\s+)?(?:hi|hello|hey|thanks?|thank you|good (?:morning|night)|text|say|reply|rewrite|rephrase|translate|shorten|make this|fix (?:the )?(?:spelling|grammar)|write (?:a |an )?(?:short |quick |one.line )?(?:text|message|note|email))\b/i;

export function chatEffort(text: string, options?: Pick<Turn, "effort" | "image">): NonNullable<Progress["effort"]> {
  const prompt = text.trim();
  if (options?.effort === "high" || deepTask.test(prompt) ||
    (synthesis.test(prompt) && (prompt.length >= 100 || options?.image))) return "high";
  if (!options?.image && prompt.length <= 180 && simple.test(prompt) && !synthesis.test(prompt) &&
    !/\b(?:because|why|calculate|except|unless|if|before|after|instead|actually|but)\b|[?\n]/i.test(prompt)) return "low";
  return "medium";
}
