// 零依赖纯前端 QR Code (ISO/IEC 18004, Byte Mode, ECC Level M, Version 1-6) SVG 生成器
(function (global) {
  const VERSIONS = [
    null,
    { size: 21, dataCodewords: 16, ecPerBlock: 10, blocks: 1, align: [] },
    { size: 25, dataCodewords: 28, ecPerBlock: 16, blocks: 1, align: [6, 18] },
    { size: 29, dataCodewords: 44, ecPerBlock: 26, blocks: 1, align: [6, 22] },
    { size: 33, dataCodewords: 64, ecPerBlock: 18, blocks: 2, align: [6, 26] },
    { size: 37, dataCodewords: 86, ecPerBlock: 24, blocks: 2, align: [6, 30] },
    { size: 41, dataCodewords: 108, ecPerBlock: 16, blocks: 4, align: [6, 34] },
  ];

  // GF(256) 对数表与反对数表（本原多项式 x^8 + x^4 + x^3 + x^2 + 1 = 0x11D）
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  }

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const rem = new Uint8Array(ecCount);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      for (let j = 0; j < ecCount - 1; j++) {
        rem[j] = rem[j + 1];
      }
      rem[ecCount - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecCount; j++) {
          rem[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return rem;
  }

  function encodeBits(text) {
    const bytes = new TextEncoder().encode(text);
    let verIdx = -1;
    for (let v = 1; v < VERSIONS.length; v++) {
      if (bytes.length + 2 <= VERSIONS[v].dataCodewords) {
        verIdx = v;
        break;
      }
    }
    if (verIdx === -1) {
      throw new Error('QR 内容超出长度上限 (106 字节)');
    }
    const spec = VERSIONS[verIdx];
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };

    // Mode: Byte (0100) + 8-bit length
    pushBits(0b0100, 4);
    pushBits(bytes.length, 8);
    for (const b of bytes) pushBits(b, 8);

    const maxBits = spec.dataCodewords * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    pushBits(0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataBytes = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      dataBytes.push(b);
    }

    const padBytes = [0xec, 0x11];
    let padIdx = 0;
    while (dataBytes.length < spec.dataCodewords) {
      dataBytes.push(padBytes[padIdx % 2]);
      padIdx++;
    }

    // 分块并交织数据码字与纠错码字
    const blockSize = spec.dataCodewords / spec.blocks;
    const dataBlocks = [];
    const ecBlocks = [];
    for (let b = 0; b < spec.blocks; b++) {
      const slice = dataBytes.slice(b * blockSize, (b + 1) * blockSize);
      dataBlocks.push(slice);
      ecBlocks.push(rsEncode(slice, spec.ecPerBlock));
    }

    const finalBytes = [];
    for (let i = 0; i < blockSize; i++) {
      for (let b = 0; b < spec.blocks; b++) finalBytes.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < spec.ecPerBlock; i++) {
      for (let b = 0; b < spec.blocks; b++) finalBytes.push(ecBlocks[b][i]);
    }

    const finalBits = [];
    for (const byte of finalBytes) {
      for (let i = 7; i >= 0; i--) finalBits.push((byte >> i) & 1);
    }
    return { verIdx, spec, finalBits };
  }

  function formatBitsForMask(mask) {
    // ECC Level M = 00
    const data = (0b00 << 3) | mask;
    let rem = data << 10;
    for (let i = 14; i >= 10; i--) {
      if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function buildMatrix(verIdx, spec, finalBits) {
    const n = spec.size;
    const isFunc = Array.from({ length: n }, () => new Uint8Array(n));
    const base = Array.from({ length: n }, () => new Uint8Array(n));

    const setFunc = (r, c, dark) => {
      if (r < 0 || r >= n || c < 0 || c >= n) return;
      isFunc[r][c] = 1;
      base[r][c] = dark ? 1 : 0;
    };

    const drawFinder = (top, left) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = top + dr;
          const c = left + dc;
          if (r < 0 || r >= n || c < 0 || c >= n) continue;
          const dark =
            dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFunc(r, c, dark);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, n - 7);
    drawFinder(n - 7, 0);

    // Timing patterns
    for (let i = 8; i < n - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Alignment patterns
    for (const r of spec.align) {
      for (const c of spec.align) {
        if ((r === 6 && c === 6) || (r === 6 && c === n - 7) || (r === n - 7 && c === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setFunc(r + dr, c + dc, dark);
          }
        }
      }
    }

    // Reserve format info + dark module
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        setFunc(8, i, false);
        setFunc(i, 8, false);
      }
    }
    for (let i = n - 8; i < n; i++) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
    setFunc(4 * verIdx + 9, 8, true);

    // Place data bits (zigzag)
    let bitIdx = 0;
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      const upward = ((right + 1) & 2) === 0;
      for (let vert = 0; vert < n; vert++) {
        const r = upward ? n - 1 - vert : vert;
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          if (!isFunc[r][c]) {
            base[r][c] = bitIdx < finalBits.length ? finalBits[bitIdx++] : 0;
          }
        }
      }
    }

    const maskFns = [
      (r, c) => (r + c) % 2 === 0,
      (r) => r % 2 === 0,
      (_, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
      (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
    ];

    const applyFormat = (mat, mask) => {
      const fb = formatBitsForMask(mask);
      for (let i = 0; i <= 5; i++) mat[8][i] = (fb >> (14 - i)) & 1;
      mat[8][7] = (fb >> 8) & 1;
      mat[8][8] = (fb >> 7) & 1;
      mat[7][8] = (fb >> 6) & 1;
      for (let i = 9; i < 15; i++) mat[14 - i][8] = (fb >> (14 - i)) & 1;

      for (let i = 0; i < 8; i++) mat[8][n - 1 - i] = (fb >> i) & 1;
      for (let i = 8; i < 15; i++) mat[n - 15 + i][8] = (fb >> i) & 1;
      mat[n - 8][8] = 1;
    };

    const penaltyScore = (mat) => {
      let score = 0;
      for (let r = 0; r < n; r++) {
        let runColor = mat[r][0], runLen = 1;
        for (let c = 1; c < n; c++) {
          if (mat[r][c] === runColor) {
            runLen++;
            if (runLen === 5) score += 3;
            else if (runLen > 5) score += 1;
          } else {
            runColor = mat[r][c];
            runLen = 1;
          }
        }
      }
      for (let c = 0; c < n; c++) {
        let runColor = mat[0][c], runLen = 1;
        for (let r = 1; r < n; r++) {
          if (mat[r][c] === runColor) {
            runLen++;
            if (runLen === 5) score += 3;
            else if (runLen > 5) score += 1;
          } else {
            runColor = mat[r][c];
            runLen = 1;
          }
        }
      }
      for (let r = 0; r < n - 1; r++) {
        for (let c = 0; c < n - 1; c++) {
          const v = mat[r][c];
          if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) score += 3;
        }
      }
      return score;
    };

    let bestMat = null;
    let bestScore = Infinity;
    for (let m = 0; m < 8; m++) {
      const mat = base.map((row) => Uint8Array.from(row));
      const fn = maskFns[m];
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (!isFunc[r][c] && fn(r, c)) mat[r][c] ^= 1;
        }
      }
      applyFormat(mat, m);
      const s = penaltyScore(mat);
      if (s < bestScore) {
        bestScore = s;
        bestMat = mat;
      }
    }
    return bestMat;
  }

  function renderQRCodeSvg(text, quietZone = 3) {
    const { verIdx, spec, finalBits } = encodeBits(text);
    const mat = buildMatrix(verIdx, spec, finalBits);
    const n = mat.length;
    const total = n + quietZone * 2;
    let pathD = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (mat[r][c]) {
          pathD += `M${c + quietZone},${r + quietZone}h1v1h-1z`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${pathD}" fill="#0f172a"/></svg>`;
  }

  global.ShadowQR = { renderQRCodeSvg, encodeBits, buildMatrix };
})(typeof window !== 'undefined' ? window : globalThis);
