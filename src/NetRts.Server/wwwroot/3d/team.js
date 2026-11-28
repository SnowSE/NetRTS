// 3D match view: the players' colors.
import * as THREE from 'three';

/** Bright, color-blind-friendly player colors (the site's dark palette): they read well in daylight. */
export const TEAM = ['#e69f00', '#56b4e9', '#2fc497', '#e68fc3', '#ff6b5e', '#b39ddb', '#d4d45a', '#4dd0e1',
  '#bcaaa4', '#f48fb1', '#9fa8da', '#aed581', '#ffab40', '#80cbc4', '#ce93d8', '#b0bec5'].map((c) => new THREE.Color(c));
export const teamOf = (slot) => TEAM[((slot % TEAM.length) + TEAM.length) % TEAM.length];
export const teamRGB = (slot) => { const c = teamOf(slot); return [c.r, c.g, c.b]; };

