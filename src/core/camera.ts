const KEY = 'gesture-lab.camera';

function getStream(deviceId?: string) {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      facingMode: deviceId ? undefined : 'user', // phones: the selfie camera
      width: { ideal: 1280 },
      height: { ideal: 720 }, // 720p: most webcams reach 60 fps only at or below it, and it halves upload cost
      frameRate: { ideal: 60 },
    },
  });
}

export async function listCameras() {
  return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
}

function stop(s?: MediaStream | null) {
  s?.getTracks().forEach((t) => t.stop());
}

/** Open a camera: the one the user picked last time (localStorage), otherwise the system default. */
export async function openCamera(video: HTMLVideoElement, chosen?: string) {
  stop(video.srcObject as MediaStream | null);
  if (chosen) localStorage.setItem(KEY, chosen);
  const saved = chosen ?? localStorage.getItem(KEY) ?? undefined;

  const stream = await getStream(saved).catch(() => getStream());
  const cams = await listCameras(); // labels are only filled in after permission is granted

  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play();
  while (!video.videoWidth) await new Promise((r) => setTimeout(r, 30));
  const s = stream.getVideoTracks()[0].getSettings();
  return { deviceId: s.deviceId ?? '', cams, width: video.videoWidth, height: video.videoHeight, fps: s.frameRate };
}

