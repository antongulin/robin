/** Offline Messages API replies in the documented event order, with block data split over deltas. */
const USAGE = { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 };

function event(data) {
  return `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
}

function halves(text) {
  const middle = Math.ceil(text.length / 2);
  return [text.slice(0, middle), text.slice(middle)].filter(Boolean);
}

function block(content, index) {
  const start = {
    thinking: { type: "thinking", thinking: "", signature: "" },
    text: { type: "text", text: "" },
    tool_use: { type: "tool_use", id: content.id, name: content.name, input: {} },
  }[content.type];
  const deltas = {
    thinking: () => [{ type: "signature_delta", signature: content.signature }],
    text: () => halves(content.text).map(text => ({ type: "text_delta", text })),
    tool_use: () => halves(JSON.stringify(content.input)).map(partial_json => ({ type: "input_json_delta", partial_json })),
  }[content.type]();
  return event({ type: "content_block_start", index, content_block: start }) +
    deltas.map(delta => event({ type: "content_block_delta", index, delta })).join("") +
    event({ type: "content_block_stop", index });
}

/** The start of a reply, up to and including its content. */
function sseStart({ content = [], usage = USAGE, model = "claude-opus-5-6" } = {}) {
  return event({ type: "message_start", message: { id: "msg_offline", type: "message", role: "assistant", model, content: [],
    stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } }) + content.map(block).join("");
}

function sseMessage(reply) {
  const { stop_reason = "end_turn", stop_details = null, usage = USAGE } = reply;
  return sseStart(reply) + event({ type: "message_delta", delta: { stop_reason, stop_sequence: null, stop_details }, usage }) +
    event({ type: "message_stop" });
}

function sseError(type, message) {
  return event({ type: "error", error: { type, message } });
}

module.exports = { sseStart, sseMessage, sseError };
