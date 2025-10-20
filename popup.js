(async function() {
    const LOG_TAG = "PeaceView - popup.js:";

    console.log(`${LOG_TAG} loading models`);

    await faceapi.nets.ssdMobilenetv1.loadFromUri('model');
    await faceapi.nets.faceLandmark68Net.loadFromUri('model');
    await faceapi.nets.faceRecognitionNet.loadFromUri('model');

    console.log(`${LOG_TAG} models loaded`);

    const upload = document.getElementById('uploadFace');
    const status = document.getElementById('uploadStatus');

    // threshold elements
    const blurThresholdSlider = document.getElementById('blurThreshold');
    const blurThresholdValue = document.getElementById('blurThresholdValue');
    const distanceThresholdSlider = document.getElementById('distanceThreshold');
    const distanceThresholdValue = document.getElementById('distanceThresholdValue');
    const saveThresholdsButton = document.getElementById('saveThresholds');

    // load saved threshold values
    chrome.storage.local.get({
        blurThreshold: 0.4,
        distanceThreshold: 0.65
    }, (data) => {
        blurThresholdSlider.value = data.blurThreshold;
        blurThresholdValue.textContent = data.blurThreshold;
        distanceThresholdSlider.value = data.distanceThreshold;
        distanceThresholdValue.textContent = data.distanceThreshold;
    });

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

    // update displayed value when sliders change
    blurThresholdSlider.addEventListener('input', () => {
        blurThresholdValue.textContent = blurThresholdSlider.value;
    });

    distanceThresholdSlider.addEventListener('input', () => {
        distanceThresholdValue.textContent = distanceThresholdSlider.value;
    });

    // save threshold values
    saveThresholdsButton.addEventListener('click', () => {
        const blurThreshold = parseFloat(blurThresholdSlider.value);
        const distanceThreshold = parseFloat(distanceThresholdSlider.value);

        chrome.storage.local.set({
            blurThreshold: blurThreshold,
            distanceThreshold: distanceThreshold
        }, () => {
            status.textContent = "Threshold settings saved.";
            status.className = "success";
        });
    });

})();
