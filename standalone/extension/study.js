/* Shared rendering and evidence selection. No network access or model-generated markup. */
(() => {
  const C = globalThis.ListenTutorCore;
  function select(type, at, duration, courseKey, transcript, shots, notes, scope, start = Math.max(0, at - 90)) {
    if (type === 'ai.recent') {
      if (!C.finite(start, 0, at) || start >= at) C.fail('请播放到标记起点之后，或重新选择范围');
      transcript = transcript.filter(s => s.t1 > start && s.t0 < at);
      if (!transcript.length) C.fail('这段时间没有已定稿的口述，请等待识别或切换到有转写的位置。');
      notes = ''; shots = [];
      scope = `仅视频约 ${Math.floor(start)}–${Math.floor(at)} 秒内相交的定稿口述。边界可能多出半句话，可能存在缺口、回听与重复。`;
    }
    return C.validateMaterials({ transcript, shots, notes, sourceScope: scope.trim() || '只限所附转写及手动材料。覆盖范围未经核实，可能有重复或缺失。' }, courseKey, duration);
  }
  function diagramSVG(d) {
    const escape = str => str.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
    const out = [];
    let y = 22;
    function lines(s, x, n, size, color, weight) {
      const letters = Array.from(s);
      for (let j = 0; j < letters.length; j += n) {
        y += size + 9;
        out.push('<text x="' + x + '" y="' + y + '" font-size="' + size + '" font-weight="' + weight + '" fill="' + color + '">' + escape(letters.slice(j,j+n).join('')) + '</text>');
      }
    }
    lines('课堂机制图  /  AI 示意 · 请核对原课', 28, 34, 17, '#5c55c8', 600);
    y += 5; lines(d.title, 28, 18, 28, '#232539', 700);
    d.steps.forEach((step, i) => {
      y += i ? 39 : 23;
      const top = y;
      if (i) out.push('<path d="M298 '+(y-31)+'v21m-8-8 8 8 8-8" fill="none" stroke="#675eda" stroke-width="3"/>');
      const h = Math.ceil(Array.from(step).length / 20) * 33 + 32;
      out.push('<rect x="24" y="'+top+'" width="552" height="'+h+'" rx="14" fill="'+(i===d.steps.length-1?'#5449c3':'#f0efff')+'"/>');
      y += 5; lines(step, 50, 20, 24, i===d.steps.length-1?'#ffffff':'#292849', 550);
      y = top+h;
    });
    y += 13; lines(d.note, 28, 27, 19, '#54556e', 400);
    return '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="'+(y+30)+'" viewBox="0 0 600 '+(y+30)+'" font-family="PingFang SC, system-ui, sans-serif"><rect width="100%" height="100%" fill="#ffffff"/>'+out.join('')+'</svg>';
  }
  globalThis.ListenTutorStudy = Object.freeze({ select, diagramSVG });
})();
