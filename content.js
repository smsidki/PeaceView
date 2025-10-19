(async function() {
    // load face detection model
    await faceapi.nets.ssdMobilenetv1.loadFromUri(chrome.runtime.getURL('model'));
    await faceapi.nets.faceRecognitionNet.loadFromUri(chrome.runtime.getURL('model'));
    await faceapi.nets.faceLandmark68Net.loadFromUri(chrome.runtime.getURL('model'));

    // load face descriptor
    const faceData = await fetch(chrome.runtime.getURL('face-list.json')).then(r => r.json());
    const labeledFaces = await Promise.all(
        faceData.map(async p => {
            const img = await faceapi.fetchImage(chrome.runtime.getURL(p.image));
            const detections = await faceapi.detectSingleFace(img).withFaceLandmarks().withFaceDescriptor();
            return new faceapi.LabeledFaceDescriptors(p.name, [detections.descriptor]);
        })
    );

    const matcher = new faceapi.FaceMatcher(labeledFaces, 0.6);

    // observe new image on the page
    const observer = new MutationObserver(() => {
        blurFaces();
    });

    observer.observe(document.body, { childList: true, subtree: true });
    blurFaces();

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
})();