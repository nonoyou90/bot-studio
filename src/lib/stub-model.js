'use strict';
// A scripted stand-in for the model.
//
// It is not an assistant and does not pretend to be one: it plays the exact
// moves a caller hands it, one per step, so the rest of the model path — the
// tool definitions, the tool calls, the results the model reads back, and the
// reply the patient gets — runs for real. Tests use it to exercise that path
// with no key and no network; nothing here decides anything on its own.

let counter = 0;

function create(moves) {
  const queue = (moves || []).slice();
  return {
    name: 'stub',
    async chat({ messages }) {
      const move = queue.shift();
      if (!move) return { text: '', toolCalls: [] };
      const lastTool = [...(messages || [])].reverse().find((m) => m.role === 'tool');
      if (move.call) {
        counter += 1;
        return {
          text: move.say || '',
          toolCalls: [{ id: 'stub_call_' + counter, name: move.call.name, args: move.call.args || {} }],
        };
      }
      // A spoken line: fixed, or built from the tool result the model just read.
      const text = typeof move.say === 'function' ? move.say(lastTool ? lastTool.result : null) : move.say;
      return { text: text || '', toolCalls: [] };
    },
  };
}

module.exports = { create };
