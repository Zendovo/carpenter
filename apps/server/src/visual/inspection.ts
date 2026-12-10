/** Executed in Chrome after fonts and assets settle, in canvas pixel coordinates. */
export const renderedInspection = `(() => {
  const stage = document.querySelector('.stage');
  const findings = [];
  const tolerance = 2;
  const minimumClearance = 8;
  const canvas = stage.getBoundingClientRect();
  const exceeds = (rect, box) => rect.left < box.left - tolerance || rect.right > box.right + tolerance ||
    rect.top < box.top - tolerance || rect.bottom > box.bottom + tolerance;
  for (const text of stage.querySelectorAll('.tx')) {
    const container = text.parentElement;
    const id = container.dataset.id ?? container.dataset.composedText;
    const box = container.getBoundingClientRect();
    const sequence = container.parentElement;
    const participants = sequence.hasAttribute('data-sequence-diagram') && /\\.message-\\d+-label$/.test(id)
      ? Array.from(sequence.querySelectorAll(':scope > [data-sequence-participant]'), node => node.getBoundingClientRect())
      : [];
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let overflow = false;
    let crowded = false;
    while (walker.nextNode()) {
      if (!walker.currentNode.textContent.trim()) continue;
      range.selectNodeContents(walker.currentNode);
      for (const rect of range.getClientRects()) {
        overflow ||= exceeds(rect, box) || exceeds(rect, canvas);
        crowded ||= participants.some(participant =>
          rect.left < participant.right + minimumClearance && rect.right > participant.left - minimumClearance &&
          rect.top < participant.bottom + minimumClearance && rect.bottom > participant.top - minimumClearance);
      }
    }
    if (overflow) findings.push(id + ': rendered text extends beyond its box or the slide');
    if (crowded) findings.push(id + ': rendered message label comes within 8 px of a participant box');
  }
  return findings;
})()`;
