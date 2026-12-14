const { expect, test } = require("./helpers/fingerprint-fixture");
const { enableFingerprintMask } = require("./helpers/extension");
const { uaFullVersion } = require("./helpers/ua-profile");

test("Fingerprint masking returns standard keyboard layout", async ({ extension, page }) => {
  expect(await page.evaluate(() => typeof navigator.keyboard?.getLayoutMap)).toBe("function");
  await enableFingerprintMask(extension, page);

  const result = await page.evaluate(async () => {
    const map = await navigator.keyboard.getLayoutMap();
    return {
      hasKeyA: map.has("KeyA"),
      keyA: map.get("KeyA"),
      keyZ: map.get("KeyZ"),
      key1: map.get("Digit1"),
      size: map.size,
    };
  });

  expect(result.hasKeyA).toBe(true);
  expect(result.keyA).toBe("KeyA");
  expect(result.keyZ).toBe("KeyZ");
  expect(result.key1).toBe("Digit1");
  expect(result.size).toBeGreaterThan(40);
});

test("Fingerprint masking empties media device enumeration", async ({ extension, page }) => {
  expect(await page.evaluate(() => typeof navigator.mediaDevices?.enumerateDevices)).toBe(
    "function"
  );
  await enableFingerprintMask(extension, page);

  const result = await page.evaluate(async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return {
      length: devices.length,
      isArray: Array.isArray(devices),
    };
  });

  expect(result.length).toBe(0);
  expect(result.isArray).toBe(true);
});

test("Fingerprint masking standardizes permissions.query responses", async ({
  extension,
  page,
}) => {
  expect(await page.evaluate(() => typeof navigator.permissions?.query)).toBe("function");
  await enableFingerprintMask(extension, page);

  const result = await page.evaluate(async () => {
    const notifications = await navigator.permissions.query({ name: "notifications" });
    const clipboard = await navigator.permissions.query({ name: "clipboard-read" });
    const camera = await navigator.permissions.query({ name: "camera" });
    const microphone = await navigator.permissions.query({ name: "microphone" });
    return {
      notificationState: notifications.state,
      notificationName: notifications.name,
      clipboardState: clipboard.state,
      clipboardName: clipboard.name,
      cameraState: camera.state,
      cameraName: camera.name,
      microphoneState: microphone.state,
      microphoneName: microphone.name,
    };
  });

  expect(result.notificationState).toBe("prompt");
  expect(result.notificationName).toBe("notifications");
  expect(result.clipboardState).toBe("prompt");
  expect(result.clipboardName).toBe("clipboard-read");
  expect(result.cameraState).toBe("prompt");
  expect(result.cameraName).toBe("camera");
  expect(result.microphoneState).toBe("prompt");
  expect(result.microphoneName).toBe("microphone");
});

test("Fingerprint masking aligns matchMedia with desktop persona", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  await enableFingerprintMask(extension, page);

  const result = await page.evaluate(() => ({
    hoverHover: window.matchMedia("(hover: hover)").matches,
    hoverNone: window.matchMedia("(hover: none)").matches,
    pointerFine: window.matchMedia("(pointer: fine)").matches,
    pointerCoarse: window.matchMedia("(pointer: coarse)").matches,
    anyHoverHover: window.matchMedia("(any-hover: hover)").matches,
    anyHoverNone: window.matchMedia("(any-hover: none)").matches,
    anyPointerFine: window.matchMedia("(any-pointer: fine)").matches,
    anyPointerCoarse: window.matchMedia("(any-pointer: coarse)").matches,
  }));

  expect(result.hoverHover).toBe(true);
  expect(result.hoverNone).toBe(false);
  expect(result.pointerFine).toBe(true);
  expect(result.pointerCoarse).toBe(false);
  expect(result.anyHoverHover).toBe(true);
  expect(result.anyHoverNone).toBe(false);
  expect(result.anyPointerFine).toBe(true);
  expect(result.anyPointerCoarse).toBe(false);
});

test("Fingerprint masking leaves prefers-color-scheme to the browser", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  await enableFingerprintMask(extension, page);

  for (const colorScheme of /** @type {const} */ (["light", "dark"])) {
    await page.emulateMedia({ colorScheme });
    const result = await page.evaluate(() => {
      const style = document.createElement("style");
      style.textContent = "@media (prefers-color-scheme: dark) { body { color: rgb(1, 2, 3); } }";
      document.head.append(style);
      const cssDark = getComputedStyle(document.body).color === "rgb(1, 2, 3)";
      style.remove();
      // The native getter throws "Illegal invocation" on a wrapped MediaQueryList.
      const matches = Object.getOwnPropertyDescriptor(MediaQueryList.prototype, "matches").get;
      return {
        cssDark,
        jsDark: matches.call(matchMedia("(prefers-color-scheme: dark)")),
        jsLight: matches.call(matchMedia("(prefers-color-scheme: light)")),
      };
    });
    expect(result).toEqual({
      cssDark: colorScheme === "dark",
      jsDark: colorScheme === "dark",
      jsLight: colorScheme === "light",
    });
  }
});

test("Fingerprint masking masks uaFullVersion in high entropy values", async ({
  extension,
  page,
}) => {
  expect(await page.evaluate(() => typeof navigator.userAgentData?.getHighEntropyValues)).toBe(
    "function"
  );
  await enableFingerprintMask(extension, page);

  const result = await page.evaluate(async () => {
    const values = await navigator.userAgentData.getHighEntropyValues(["uaFullVersion"]);
    return {
      uaFullVersion: values.uaFullVersion,
    };
  });

  expect(result.uaFullVersion).toBe(uaFullVersion);
});

test("Fingerprint masking returns plausible mediaCapabilities info", async ({
  extension,
  page,
}) => {
  expect(await page.evaluate(() => typeof navigator.mediaCapabilities?.decodingInfo)).toBe(
    "function"
  );
  expect(await page.evaluate(() => typeof navigator.mediaCapabilities?.encodingInfo)).toBe(
    "function"
  );
  await enableFingerprintMask(extension, page);

  const result = await page.evaluate(async () => {
    const decoding = await navigator.mediaCapabilities.decodingInfo({
      type: "file",
      video: {
        contentType: 'video/webm; codecs="vp09.00.10.08"',
        width: 1920,
        height: 1080,
        bitrate: 5000000,
        framerate: 30,
      },
    });
    const encoding = await navigator.mediaCapabilities.encodingInfo({
      type: "record",
      video: {
        contentType: 'video/webm; codecs="vp09.00.10.08"',
        width: 1920,
        height: 1080,
        bitrate: 5000000,
        framerate: 30,
      },
    });
    return {
      decodingSupported: decoding.supported,
      decodingSmooth: decoding.smooth,
      decodingPowerEfficient: decoding.powerEfficient,
      encodingSupported: encoding.supported,
      encodingSmooth: encoding.smooth,
      encodingPowerEfficient: encoding.powerEfficient,
    };
  });

  expect(result.decodingSupported).toBe(true);
  expect(result.decodingSmooth).toBe(true);
  expect(result.decodingPowerEfficient).toBe(true);
  expect(result.encodingSupported).toBe(true);
  expect(result.encodingSmooth).toBe(true);
  expect(result.encodingPowerEfficient).toBe(true);
});

test("Fingerprint masking hides WebGPU adapter behind null", async ({ extension, page }) => {
  expect(await page.evaluate(() => typeof navigator.gpu?.requestAdapter)).toBe("function");
  await enableFingerprintMask(extension, page);

  expect(await page.evaluate(() => navigator.gpu.requestAdapter())).toBeNull();
});

test("Fingerprint masking hides hardware availability APIs", async ({ extension, server }) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));

  await enableFingerprintMask(extension, page);

  const result = await page.evaluate(() => ({
    bluetooth: navigator.bluetooth,
    hid: navigator.hid,
    presentation: navigator.presentation,
    serial: navigator.serial,
    usb: navigator.usb,
    wakeLock: navigator.wakeLock,
    xr: navigator.xr,
  }));

  expect(result.bluetooth).toBeUndefined();
  expect(result.hid).toBeUndefined();
  expect(result.presentation).toBeUndefined();
  expect(result.serial).toBeUndefined();
  expect(result.usb).toBeUndefined();
  expect(result.wakeLock).toBeUndefined();
  expect(result.xr).toBeUndefined();
});

test("Fingerprint masking returns false for navigator.javaEnabled()", async ({
  extension,
  page,
}) => {
  expect(await page.evaluate(() => typeof navigator.javaEnabled)).toBe("function");
  await enableFingerprintMask(extension, page);

  const result = await page.evaluate(() => {
    const maskedValue = navigator.javaEnabled();
    const toStringResult = Function.prototype.toString.call(navigator.javaEnabled);
    return { maskedValue, toStringResult };
  });

  expect(result.maskedValue).toBe(false);
  expect(result.toStringResult).toContain("[native code]");
});

test("Fingerprint masking suppresses RTCPeerConnection ICE candidate listeners", async ({
  extension,
  page,
}) => {
  expect(await page.evaluate(() => typeof RTCPeerConnection)).toBe("function");
  await enableFingerprintMask(extension, page);

  const result = await page.evaluate(async () => {
    const pc = new RTCPeerConnection({ iceServers: [] });
    let iceCandidateFired = false;
    pc.addEventListener("icecandidate", () => {
      iceCandidateFired = true;
    });
    pc.createDataChannel("test");
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
    pc.close();
    return { iceCandidateFired };
  });

  expect(result.iceCandidateFired).toBe(false);
});

test("Fingerprint masking standardizes AudioContext sampleRate", async ({ extension, page }) => {
  expect(await page.evaluate(() => typeof AudioContext)).toBe("function");
  await enableFingerprintMask(extension, page);

  const result = await page.evaluate(() => {
    const descriptorFor = (object, prop) => {
      let cursor = Object.getPrototypeOf(object);
      while (cursor) {
        const desc = Object.getOwnPropertyDescriptor(cursor, prop);
        if (desc) return desc;
        cursor = Object.getPrototypeOf(cursor);
      }
      return null;
    };
    const ctx = new AudioContext();
    const sampleRate = ctx.sampleRate;
    const sampleRateDesc = descriptorFor(ctx, "sampleRate");
    const getterStr =
      sampleRateDesc && typeof sampleRateDesc.get === "function"
        ? Function.prototype.toString.call(sampleRateDesc.get)
        : "";
    ctx.close();
    return { sampleRate, getterStr };
  });

  expect(result.sampleRate).toBe(48000);
  expect(result.getterStr).toContain("[native code]");
});

test("Fingerprint masking standardizes AudioContext baseLatency and outputLatency", async ({
  extension,
  page,
}) => {
  expect(await page.evaluate(() => typeof AudioContext)).toBe("function");
  await enableFingerprintMask(extension, page);

  const result = await page.evaluate(() => {
    const ctx = new AudioContext();
    const baseLatency = ctx.baseLatency;
    const outputLatency = ctx.outputLatency;
    ctx.close();
    return { baseLatency, outputLatency };
  });

  expect(result).toEqual({ baseLatency: 0.005, outputLatency: 0.01 });
});

test("Fingerprint masking keeps Canvas measureText widths usable and stable", async ({
  extension,
  page,
}) => {
  const measure = () =>
    page.evaluate(() => {
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.font = "16px Arial";
      return ctx.measureText("hello").width;
    });
  const plain = await measure();
  expect(plain).toBeGreaterThan(0);
  await enableFingerprintMask(extension, page);

  const masked = await measure();
  expect(masked).toBeGreaterThan(0);
  // The seeded adjustment can be zero, but never exceeds two 1/32 px steps.
  expect(Math.abs(masked - plain)).toBeLessThanOrEqual(2 / 32);
  expect(await measure()).toBe(masked);
});

test("Fingerprint masking standardizes media canPlayType responses", async ({
  extension,
  server,
}) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await enableFingerprintMask(extension, page);

  const result = await page.evaluate(() => {
    const video = document.createElement("video");
    return {
      mp4: video.canPlayType("video/mp4"),
      webm: video.canPlayType("video/webm"),
      mp3: video.canPlayType("audio/mpeg"),
      ogg: video.canPlayType("video/ogg"),
    };
  });

  expect(result.mp4).toBe("probably");
  expect(result.webm).toBe("probably");
  expect(result.mp3).toBe("probably");
  expect(result.ogg).toBe("probably");
});

test("Fingerprint masking standardizes CSS.supports responses", async ({ extension, server }) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await enableFingerprintMask(extension, page);

  const result = await page.evaluate(() => ({
    grid: CSS.supports("display", "grid"),
    flex: CSS.supports("display", "flex"),
    gap: CSS.supports("gap", "1px"),
    aspectRatio: CSS.supports("aspect-ratio", "1/1"),
  }));

  expect(result.grid).toBe(true);
  expect(result.flex).toBe(true);
  expect(result.gap).toBe(true);
  expect(result.aspectRatio).toBe(true);
});

test("Fingerprint masking standardizes window outer dimensions", async ({ extension, server }) => {
  const page = await extension.context.newPage();
  await page.goto(server.url("/blank.html"));
  await enableFingerprintMask(extension, page);

  const result = await page.evaluate(() => ({
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
  }));

  expect(result.outerWidth).toBe(1920);
  expect(result.outerHeight).toBe(1080);
});

test("Fingerprint masking returns standard productSub", async ({ extension, page }) => {
  expect(await page.evaluate(() => typeof navigator.productSub)).toBe("string");
  await enableFingerprintMask(extension, page);

  expect(await page.evaluate(() => navigator.productSub)).toBe("20030107");
});

test("Fingerprint masking standardizes WebGL getContextAttributes", async ({ webglPage }) => {
  const result = await webglPage.evaluate(() => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl");
    const attrs = gl.getContextAttributes();
    return {
      alpha: attrs.alpha,
      antialias: attrs.antialias,
      depth: attrs.depth,
      stencil: attrs.stencil,
      premultipliedAlpha: attrs.premultipliedAlpha,
    };
  });

  expect(result.alpha).toBe(true);
  expect(result.antialias).toBe(true);
  expect(result.depth).toBe(true);
  expect(result.stencil).toBe(false);
  expect(result.premultipliedAlpha).toBe(true);
});

test("Fingerprint masking standardizes WebGL getExtension responses", async ({ webglPage }) => {
  const result = await webglPage.evaluate(() => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl");
    const debugExt = gl.getExtension("WEBGL_debug_renderer_info");
    const missingExt = gl.getExtension("FAKE_extension_xyz");
    return {
      debugIsObject: debugExt !== null && typeof debugExt === "object",
      missingIsNull: missingExt === null,
    };
  });

  expect(result.debugIsObject).toBe(true);
  expect(result.missingIsNull).toBe(true);
});

test("Fingerprint masking standardizes Notification.permission", async ({ extension, page }) => {
  expect(await page.evaluate(() => typeof window.Notification?.permission)).toBe("string");
  await enableFingerprintMask(extension, page);

  expect(await page.evaluate(() => Notification.permission)).toBe("default");
});

test("Fingerprint masking does not expose Firefox-only navigator fields in Chromium", async ({
  extension,
  page,
}) => {
  const fields = () =>
    page.evaluate(() => ({ oscpu: navigator.oscpu, buildID: navigator.buildID }));
  const plain = await fields();
  expect(plain.oscpu).toBeUndefined();
  expect(plain.buildID).toBeUndefined();
  await enableFingerprintMask(extension, page);
  expect(await fields()).toStrictEqual(plain);
});

test("Fingerprint masking silently returns null for non-numeric WebGL getParameter", async ({
  webglPage,
}) => {
  const result = await webglPage.evaluate(() => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl");

    // @ts-expect-error Exercise the masked response to a non-numeric GLenum.
    const invalidString = gl.getParameter("not_a_number");
    const invalidUndefined = gl.getParameter(undefined);
    const validVendor = gl.getParameter(gl.VENDOR);

    return {
      invalidString,
      invalidUndefined,
      validVendor: typeof validVendor === "string",
    };
  });

  expect(result.invalidString).toBeNull();
  expect(result.invalidUndefined).toBeNull();
  expect(result.validVendor).toBe(true);
});
