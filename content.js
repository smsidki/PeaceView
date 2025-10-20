(async function() {
    const LOG_TAG = "PeaceView - content.js:";
    // Default threshold values (will be overridden by stored values if available)
    let blurThreshold = 0.4;
    let distanceThreshold = 0.65;
    // maximum number of entries in the cache to limit memory usage
    const MAX_CACHE_SIZE = 500;
    // minimum time ms between processing batches
    const RATE_LIMIT = 2000;
    // maximum number of images to process in one batch
    const BATCH_SIZE = 5;
    // debounce delay ms
    const DEBOUNCE_DELAY = 500;

    // load threshold values from storage
    await new Promise((resolve) => {
        chrome.storage.local.get({
            blurThreshold: 0.4,
            distanceThreshold: 0.65
        }, (data) => {
            blurThreshold = data.blurThreshold;
            distanceThreshold = data.distanceThreshold;
            console.log(`${LOG_TAG} loaded thresholds - blur: ${blurThreshold}, distance: ${distanceThreshold}`);
            resolve();
        });
    });

    // queue for batch processing
    let imageQueue = [];
    // flag to track if processing is in progress
    let isProcessing = false;
    // timestamp of last processing to implement rate limiting
    let lastProcessTime = 0;
    // debounce timeout ID
    let debounceTimeout = null;

    // cache for processed images to avoid redundant work
    const processedImages = new Map();
    // function to limit cache size
    function limitCacheSize() {
        if (processedImages.size > MAX_CACHE_SIZE) {
            // remove the oldest entries (first 20% of the cache)
            const entriesToRemove = Math.floor(MAX_CACHE_SIZE * 0.2);
            const keys = Array.from(processedImages.keys()).slice(0, entriesToRemove);
            keys.forEach(key => processedImages.delete(key));
            console.log(`${LOG_TAG} cache cleanup, removed ${entriesToRemove} entries`);
        }
    }

    console.log(`${LOG_TAG} loading face detection models`);

    // load face detection model
    await faceapi.nets.ssdMobilenetv1.loadFromUri(chrome.runtime.getURL('model'));
    await faceapi.nets.faceRecognitionNet.loadFromUri(chrome.runtime.getURL('model'));
    await faceapi.nets.faceLandmark68Net.loadFromUri(chrome.runtime.getURL('model'));

    console.log(`${LOG_TAG} models loaded successfully`);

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
    const customFaceDescriptors = (customFaceData || []).map((datum) =>
        new faceapi.LabeledFaceDescriptors(datum.name, [new Float32Array(datum.descriptor)])
    );

    const labeledFaces = [...defaultFaceDescriptors.filter(Boolean), ...customFaceDescriptors];
    const matcher = new faceapi.FaceMatcher(labeledFaces, distanceThreshold);

    console.log(`${LOG_TAG} face descriptors loaded`);

    // debounced function to queue images for processing
    function debouncedQueueImages() {
        if (debounceTimeout) {
            clearTimeout(debounceTimeout);
        }

        debounceTimeout = setTimeout(() => {
            queueNewImages();
            processImageQueue();
        }, DEBOUNCE_DELAY);
    }

    // observe new image on the page with debouncing
    const observer = new MutationObserver((mutations) => {
        // only queue images if mutations contain new images
        const hasNewImages = mutations.some(mutation => 
            Array.from(mutation.addedNodes).some(node => 
                node.nodeName === 'IMG' || 
                (node.querySelectorAll && node.querySelectorAll('img').length > 0)
            )
        );

        if (hasNewImages) {
            debouncedQueueImages();
        }
    });

    observer.observe(document.body, { childList: true, subtree: true });

    // initial processing
    queueNewImages();
    processImageQueue();

    // function to add new unprocessed images to the queue
    function queueNewImages() {
        const images = document.querySelectorAll("img:not([data-peace-view])");

        for (const img of images) {
            // mark the image as seen to avoid reprocessing
            img.setAttribute("data-peace-view", "true");

            // skip if already in cache or queue
            if (processedImages.has(img.src)) {
                // if this image was previously processed and should be blurred, apply blur
                const result = processedImages.get(img.src);
                if (result && result.shouldBlur) {
                    img.style.filter = "blur(10px)";
                    img.title = `Blurred: ${result.label}`;
                }
                continue;
            }

            // add to queue if not already there
            if (!imageQueue.some(queuedImg => queuedImg.src === img.src)) {
                imageQueue.push(img);
            }
        }

        console.log(`${LOG_TAG} queued ${imageQueue.length} images for processing`);
    }

    // process images in batches with rate limiting
    async function processImageQueue() {
        // if already processing or queue is empty, do nothing
        if (isProcessing || imageQueue.length === 0) {
            return;
        }

        isProcessing = true;

        try {
            // apply rate limiting
            const now = Date.now();
            const timeElapsed = now - lastProcessTime;

            if (timeElapsed < RATE_LIMIT && lastProcessTime !== 0) {
                const waitTime = RATE_LIMIT - timeElapsed;
                console.log(`${LOG_TAG} waiting ${waitTime}ms before processing`);
                await new Promise(resolve => setTimeout(resolve, waitTime));
            }

            // process a batch of images
            const batch = imageQueue.splice(0, Math.min(BATCH_SIZE, imageQueue.length));
            console.log(`${LOG_TAG} processing batch of ${batch.length} images`);

            // process each image in the batch
            await Promise.all(batch.map(img => processImage(img)));

            // update last process time
            lastProcessTime = Date.now();

            // if there are more images in the queue, schedule the next batch
            if (imageQueue.length > 0) {
                setTimeout(processImageQueue, RATE_LIMIT);
            }
        } catch (error) {
            console.error(`${LOG_TAG} error processing image queue:`, error);
        } finally {
            isProcessing = false;
        }
    }

    // process a single image with CORS handling and caching
    async function processImage(img) {
        try {
            // skip if already processed (double check)
            if (processedImages.has(img.src)) {
                return;
            }

            // clone safely to avoid CORS taint
            const safeImg = new Image();
            safeImg.crossOrigin = "anonymous";

            // if the image source is base64 or extension-local, reuse directly
            if (img.src.startsWith("data:") || img.src.startsWith("chrome-extension://")) {
                safeImg.src = img.src;
            } else {
                // otherwise, fetch it first (may fail if no CORS headers)
                const resp = await fetch(img.src, { 
                    mode: "cors",
                    // add cache control to avoid triggering reCAPTCHA
                    headers: {
                        'Cache-Control': 'max-age=0'
                    }
                }).catch(() => null);

                if (!resp || !resp.ok) {
                    console.log(`${LOG_TAG} skipped cross-origin image:`, img.src);
                    // cache the result to avoid retrying
                    processedImages.set(img.src, { shouldBlur: false });
                    // limit cache size to prevent memory issues
                    limitCacheSize();
                    return;
                }

                const blob = await resp.blob();
                safeImg.src = URL.createObjectURL(blob);
            }

            // wait for image to load
            await new Promise((resolve, reject) => {
                safeImg.onload = resolve;
                safeImg.onerror = reject;
                // add timeout to avoid hanging
                setTimeout(reject, 5000, new Error("image load timeout"));
            });

            // run detection on the safe image with a timeout
            const detectionPromise = faceapi
                .detectSingleFace(safeImg)
                .withFaceLandmarks()
                .withFaceDescriptor();

            // add timeout to face detection to prevent long-running operations
            const detection = await Promise.race([
                detectionPromise,
                new Promise((_, reject) => 
                    setTimeout(() => reject(new Error("face detection timeout")), 3000)
                )
            ]);

            if (!detection) {
                // no face detected, cache result
                processedImages.set(img.src, { shouldBlur: false });
                // limit cache size to prevent memory issues
                limitCacheSize();
                return;
            }

            const bestMatch = matcher.findBestMatch(detection.descriptor);
            console.log(`${LOG_TAG} best image match: ${bestMatch.toString()}`);
            const shouldBlur = bestMatch.label !== "unknown" && bestMatch.distance > blurThreshold;

            // cache the result
            processedImages.set(img.src, { 
                shouldBlur, 
                label: bestMatch.label 
            });

            // limit cache size to prevent memory issues
            limitCacheSize();

            // apply blur if needed
            if (shouldBlur) {
                // find all img elements with this src (using a safer method than attribute selector)
                const allImages = document.querySelectorAll('img');
                for (const imgElement of allImages) {
                    if (imgElement.src === img.src) {
                        imgElement.style.filter = "blur(10px)";
                        imgElement.title = `Blurred: ${bestMatch.label}`;
                    }
                }
                console.log(`${LOG_TAG} blurred based on image reference: ${bestMatch.label}`);
            }
        } catch (e) {
            if (e instanceof DOMException && e.name === "SecurityError") {
                console.log(`${LOG_TAG} skipped tainted image:`, img.src);
            } else {
                console.log(`${LOG_TAG} failed processing image:`, e.message);
            }
            // cache the error to avoid retrying
            processedImages.set(img.src, { shouldBlur: false, error: e.message });

            // limit cache size to prevent memory issues
            limitCacheSize();
        }
    }

    // legacy function kept for compatibility
    async function blurFacesCorsSafe() {
        queueNewImages();
        processImageQueue();
    }

    // legacy function kept for compatibility
    // noinspection JSUnusedLocalSymbols
    async function blurFaces() {
        blurFacesCorsSafe();
    }

    async function loadCensoredFaces() {
        return new Promise((resolve) => {
            chrome.storage.local.get({ censoredFaces: [] }, (data) => {
                resolve(data.censoredFaces);
            });
        });
    }
})();
