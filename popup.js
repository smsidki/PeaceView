(async function() {
    const LOG_TAG = "PeaceView - popup.js:";

    console.log(`${LOG_TAG} loading models`);

    await faceapi.nets.ssdMobilenetv1.loadFromUri('model');
    await faceapi.nets.faceLandmark68Net.loadFromUri('model');
    await faceapi.nets.faceRecognitionNet.loadFromUri('model');

    console.log(`${LOG_TAG} models loaded`);

    const upload = document.getElementById('uploadFace');
    const status = document.getElementById('uploadStatus');

    upload.addEventListener('change', async (event) => {
        const file = event.target.files[0];
        if (!file) return;

        console.log(`${LOG_TAG} received file: ${file.name}`)

        const img = await faceapi.bufferToImage(file);
        const detection = await faceapi.detectSingleFace(img).withFaceLandmarks().withFaceDescriptor();

        if (!detection) {
            status.textContent = "No face detected. Try another image.";
            status.className = "error";
            return;
        }

        const desc = Array.from(detection.descriptor);
        chrome.storage.local.get({ censoredFaces: [] }, (data) => {
            const updated = [...data.censoredFaces, {
                "name": file.name.replace(/\.[^/.]+$/, ""),
                "descriptor": desc
            }];
            chrome.storage.local.set({ censoredFaces: updated }, () => {
                status.textContent = "Face added successfully.";
                status.className = "success";
            });
        });
    });

    document.getElementById('clearFaces').addEventListener('click', () => {
        chrome.storage.local.remove('censoredFaces', () => {
            status.textContent = "All custom censorship removed.";
            status.className = "success";
        });
    });

})();
