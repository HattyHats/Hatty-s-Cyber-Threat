/**
 * ThreatSphere 3D - Geodetic & 3D Spherical Coordinate Math Utilities
 */

import * as THREE from 'three';

export const GLOBE_RADIUS = 100;

/**
 * Converts latitude and longitude to a 3D point on a sphere.
 * @param {number} lat - Latitude in degrees (-90 to +90)
 * @param {number} lon - Longitude in degrees (-180 to +180)
 * @param {number} radius - Sphere radius
 * @returns {THREE.Vector3}
 */
export function latLonToVector3(lat, lon, radius = GLOBE_RADIUS) {
  const safeLat = Math.max(-90, Math.min(90, Number(lat) || 0));
  const safeLon = Math.max(-180, Math.min(180, Number(lon) || 0));
  const phi = (90 - safeLat) * (Math.PI / 180);
  const theta = (safeLon + 180) * (Math.PI / 180);

  const x = -(radius * Math.sin(phi) * Math.cos(theta));
  const z = radius * Math.sin(phi) * Math.sin(theta);
  const y = radius * Math.cos(phi);

  return new THREE.Vector3(x, y, z);
}

