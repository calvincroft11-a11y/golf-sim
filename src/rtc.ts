/**
 * Live preview of the phone camera on the laptop over WebRTC. Video goes
 * peer-to-peer on the local network; the pairing room only carries the
 * offer/answer/ICE messages. Shot analysis does NOT use this stream — each
 * device analyses its own full-quality camera frames.
 */
import type { Signaling } from "./net";
import type { HubMsg, Ice, PhoneMsg, Sdp } from "./protocol";

const ICE: RTCConfiguration = { iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] };

/** Phone side: offer the camera track to the hub whenever the hub is present. */
export class PreviewSender {
  private pc: RTCPeerConnection | null = null;

  constructor(private sig: Signaling<PhoneMsg, HubMsg>, private stream: MediaStream) {
    sig.on("answer", (m) => this.pc?.setRemoteDescription(m.sdp).catch(console.warn));
    sig.on("ice", (m) => m.candidate && this.pc?.addIceCandidate(m.candidate).catch(() => {}));
  }

  async start() {
    this.pc?.close();
    const pc = new RTCPeerConnection(ICE);
    this.pc = pc;
    pc.onicecandidate = (e) => e.candidate && this.sig.send({ type: "ice", candidate: e.candidate.toJSON() as Ice });
    for (const track of this.stream.getVideoTracks()) {
      const sender = pc.addTrack(track, this.stream);
      const p = sender.getParameters();
      p.encodings = [{ ...(p.encodings?.[0] ?? {}), maxBitrate: 1_500_000, scaleResolutionDownBy: 2, maxFramerate: 30 }];
      p.degradationPreference = "maintain-framerate";
      sender.setParameters(p).catch(() => {});
    }
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.sig.send({ type: "offer", sdp: pc.localDescription!.toJSON() as Sdp });
  }

  stop() {
    this.pc?.close();
    this.pc = null;
  }
}

/** Hub side: answer offers and hand back the remote stream. */
export class PreviewReceiver {
  private pc: RTCPeerConnection | null = null;

  constructor(sig: Signaling<HubMsg, PhoneMsg>, onStream: (s: MediaStream | null) => void) {
    sig.on("offer", async (m) => {
      this.pc?.close();
      const pc = new RTCPeerConnection(ICE);
      this.pc = pc;
      pc.onicecandidate = (e) => e.candidate && sig.send({ type: "ice", candidate: e.candidate.toJSON() as Ice });
      pc.ontrack = (e) => onStream(e.streams[0] ?? new MediaStream([e.track]));
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" || pc.connectionState === "closed") onStream(null);
      };
      await pc.setRemoteDescription(m.sdp);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      sig.send({ type: "answer", sdp: pc.localDescription!.toJSON() as Sdp });
    });
    sig.on("ice", (m) => m.candidate && this.pc?.addIceCandidate(m.candidate).catch(() => {}));
    sig.on("peer-left", () => {
      this.pc?.close();
      this.pc = null;
      onStream(null);
    });
  }
}
