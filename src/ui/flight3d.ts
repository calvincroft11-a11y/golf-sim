/**
 * 3D driving range. Physics frame maps straight onto three.js: x = toward
 * target, y = up, z = right (a camera looking down +x with +y up has +z on its
 * right).
 */
import * as THREE from "three";
import type { Vec3 } from "../physics/flight";

const YD = 0.9144;

function label(text: string, color = "#ffffff"): THREE.Sprite {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 96;
  const ctx = c.getContext("2d")!;
  ctx.font = "bold 64px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  ctx.fillText(text, 131, 51);
  ctx.fillStyle = color;
  ctx.fillText(text, 128, 48);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false }));
  s.scale.set(16, 6, 1);
  return s;
}

export type View = "behind" | "top" | "follow";

export class FlightView {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(50, 1, 0.5, 2000);
  private ball: THREE.Mesh;
  private trail: THREE.Line;
  private history: THREE.Line[] = [];
  private anim: { pts: Vec3[]; start: number; times: number[]; landIndex: number } | null = null;
  private landing: THREE.Mesh;
  view: View = "behind";

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    host.appendChild(this.renderer.domElement);
    this.buildRange();

    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.9, 20, 14), new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x444444 }));
    this.ball.position.set(0, 0.9, 0);
    this.scene.add(this.ball);
    this.trail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffe066, linewidth: 2 }));
    this.scene.add(this.trail);
    this.landing = new THREE.Mesh(new THREE.RingGeometry(1.5, 2.4, 32), new THREE.MeshBasicMaterial({ color: 0xffe066, side: THREE.DoubleSide }));
    this.landing.rotation.x = -Math.PI / 2;
    this.landing.visible = false;
    this.scene.add(this.landing);

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.setView("behind");
    this.renderer.setAnimationLoop(() => this.tick());
  }

  private buildRange() {
    const s = this.scene;
    s.background = new THREE.Color(0x9fd3ff);
    s.fog = new THREE.Fog(0x9fd3ff, 250, 650);
    s.add(new THREE.HemisphereLight(0xffffff, 0x3a6b35, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(-50, 120, -80);
    s.add(sun);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), new THREE.MeshStandardMaterial({ color: 0x3f8f3a }));
    ground.rotation.x = -Math.PI / 2;
    s.add(ground);
    const fairway = new THREE.Mesh(new THREE.PlaneGeometry(330 * YD, 45 * YD), new THREE.MeshStandardMaterial({ color: 0x5cb85c }));
    fairway.rotation.x = -Math.PI / 2;
    fairway.position.set((330 * YD) / 2 + 5, 0.02, 0);
    s.add(fairway);
    const tee = new THREE.Mesh(new THREE.PlaneGeometry(8, 10), new THREE.MeshStandardMaterial({ color: 0x6fd36a }));
    tee.rotation.x = -Math.PI / 2;
    tee.position.set(0, 0.03, 0);
    s.add(tee);

    // centre line
    const center = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.05, 0), new THREE.Vector3(350 * YD, 0.05, 0)]),
      new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 3, gapSize: 3, transparent: true, opacity: 0.6 }),
    );
    center.computeLineDistances();
    s.add(center);

    for (let d = 50; d <= 350; d += 50) {
      const x = d * YD;
      const line = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 60 * YD), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 }));
      line.rotation.x = -Math.PI / 2;
      line.position.set(x, 0.06, 0);
      s.add(line);
      const flag = label(`${d}`);
      flag.position.set(x, 3.5, -32 * YD);
      s.add(flag);
      const flag2 = label(`${d}`);
      flag2.position.set(x, 3.5, 32 * YD);
      s.add(flag2);
    }
  }

  setView(v: View) {
    this.view = v;
    if (v === "behind" || v === "follow") {
      this.camera.up.set(0, 1, 0);
      this.camera.fov = 50;
      this.camera.position.set(-14, 6, 0);
      this.camera.lookAt(120, 0, 0);
    } else {
      // straight down, target at the top of the screen
      this.camera.up.set(1, 0, 0);
      this.camera.fov = 45;
      this.camera.position.set(150, 330, 0);
      this.camera.lookAt(150, 0, 0);
    }
    this.camera.updateProjectionMatrix();
  }

  private resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Animate a new shot; the previous one stays as a faint line. */
  play(points: Vec3[], landIndex: number, flightTime: number) {
    if (this.anim) this.archive(this.anim.pts);
    // Air points are ~20 ms apart (real time); ground points get a quick roll-out.
    const times: number[] = [];
    let t = 0;
    for (let i = 0; i < points.length; i++) {
      if (i > 0) t += i <= landIndex ? flightTime / Math.max(1, landIndex) : 0.03;
      times.push(t);
    }
    this.anim = { pts: points, start: performance.now(), times, landIndex };
    const lp = points[landIndex];
    this.landing.position.set(lp[0], 0.08, lp[2]);
    this.landing.visible = false;
  }

  private archive(pts: Vec3[]) {
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(p[0], p[1] + 0.1, p[2]))),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35 }),
    );
    this.scene.add(line);
    this.history.push(line);
    if (this.history.length > 12) {
      const old = this.history.shift()!;
      this.scene.remove(old);
      old.geometry.dispose();
    }
  }

  clearHistory() {
    for (const l of this.history) {
      this.scene.remove(l);
      l.geometry.dispose();
    }
    this.history = [];
  }

  private tick() {
    const a = this.anim;
    if (a) {
      const el = (performance.now() - a.start) / 1000;
      let i = a.times.findIndex((t) => t > el);
      if (i < 0) i = a.pts.length;
      const shown = a.pts.slice(0, Math.max(1, i));
      const cur = shown[shown.length - 1];
      this.ball.position.set(cur[0], cur[1] + 0.9, cur[2]);
      this.trail.geometry.dispose();
      this.trail.geometry = new THREE.BufferGeometry().setFromPoints(shown.map((p) => new THREE.Vector3(p[0], p[1] + 0.1, p[2])));
      this.landing.visible = i > a.landIndex;
      if (this.view === "follow") {
        const target = new THREE.Vector3(cur[0], Math.max(0, cur[1] * 0.6), cur[2]);
        const want = new THREE.Vector3(cur[0] - 35, Math.max(8, cur[1] + 6), cur[2] * 0.8);
        this.camera.position.lerp(want, 0.08);
        this.camera.lookAt(target);
      }
    }
    this.renderer.render(this.scene, this.camera);
  }
}
