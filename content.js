(async function() {
    // load face detection model
    await faceapi.nets.ssdMobilenetv1.loadFromUri(chrome.runtime.getURL('model'));
    await faceapi.nets.faceRecognitionNet.loadFromUri(chrome.runtime.getURL('model'));
    await faceapi.nets.faceLandmark68Net.loadFromUri(chrome.runtime.getURL('model'));

    // load default face descriptor
    const defaultFaceData = await fetch(chrome.runtime.getURL('face-list.json')).then(r => r.json());
    const defaultFaceDescriptors = await Promise.all(
        defaultFaceData.map(async p => {
            const img = await faceapi.fetchImage(chrome.runtime.getURL(p.image));
            const detections = await faceapi.detectSingleFace(img).withFaceLandmarks().withFaceDescriptor();
            return new faceapi.LabeledFaceDescriptors(p.name, [detections.descriptor]);
        })
    );

    // and custom descriptors (uploaded by user)
    const customFaceData = await loadCensoredFaces();
    const customFaceDescriptors = (customFaceData || []).map((desc, i) =>
        new faceapi.LabeledFaceDescriptors(`UserFace${i}`, [new Float32Array(desc)])
    );

    const labeledFaces = [...defaultFaceDescriptors.filter(Boolean), ...customFaceDescriptors];
    const matcher = new faceapi.FaceMatcher(labeledFaces, 0.6);

    // observe new image on the page
    const observer = new MutationObserver(() => {
        blurFacesCorsSafe();
    });

    observer.observe(document.body, { childList: true, subtree: true });
    blurFacesCorsSafe();

    // noinspection JSUnusedLocalSymbols
    async function blurFaces() {
        const images = document.querySelectorAll("img:not([data-peace-view])");
        for (const img of images) {
            img.setAttribute("data-peace-view", "true");
            try {
                const detection = await faceapi
                    .detectSingleFace(img)
                    .withFaceLandmarks()
                    .withFaceDescriptor();

                if (!detection) continue;
                const bestMatch = matcher.findBestMatch(detection.descriptor);

                if (bestMatch.label !== "unknown") {
                    img.style.filter = "blur(10px)";
                    img.title = `Blurred: ${bestMatch.label}`;
                }
            } catch (e) {
                console.warn("Failed blurring images:", e);
            }
        }
    }

    async function blurFacesCorsSafe() {
        const images = document.querySelectorAll("img:not([data-peace-view])");

        for (const img of images) {
            img.setAttribute("data-peace-view", "true");

            try {
                // clone safely to avoid CORS taint
                const safeImg = new Image();
                safeImg.crossOrigin = "anonymous";

                // if the image source is base64 or extension-local, reuse directly
                if (img.src.startsWith("data:") || img.src.startsWith("chrome-extension://")) {
                    safeImg.src = img.src;
                } else {
                    // otherwise, fetch it first (may fail if no CORS headers)
                    const resp = await fetch(img.src, { mode: "cors" }).catch(() => null);
                    if (!resp || !resp.ok) {
                        console.warn("Skipped cross-origin image:", img.src);
                        // skip this image safely
                        continue;
                    }

                    const blob = await resp.blob();
                    safeImg.src = URL.createObjectURL(blob);
                }

                await new Promise((resolve, reject) => {
                    safeImg.onload = resolve;
                    safeImg.onerror = reject;
                });

                // run detection on the safe image
                const detection = await faceapi
                    .detectSingleFace(safeImg)
                    .withFaceLandmarks()
                    .withFaceDescriptor();

                if (!detection) continue;

                const bestMatch = matcher.findBestMatch(detection.descriptor);
                if (bestMatch.label !== "unknown") {
                    img.style.filter = "blur(10px)";
                    img.title = `Blurred: ${bestMatch.label}`;
                    console.log("Blurred:", bestMatch.label);
                }
            } catch (e) {
                if (e instanceof DOMException && e.name === "SecurityError") {
                    console.warn("Skipped tainted image:", img.src);
                } else {
                    console.warn("Failed blurring images:", e);
                }
            }
        }
    }

    async function loadCensoredFaces() {
        return new Promise((resolve) => {
            chrome.storage.local.get({ censoredFaces: [] }, (data) => {
                resolve(data.censoredFaces.map(f => new Float32Array(f)));
            });
        });
    }
})();