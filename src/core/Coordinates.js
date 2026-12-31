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
  // Invalid coordinates must never silently become a plausible marker at 0,0.
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 ||
      !Number.isFinite(radius) || radius <= 0) {
    throw new RangeError('Invalid spherical coordinates');
  }
  const phi = (90 - lat) * (Math.PI / 180);
  // Same longitude convention as Three.js default equirectangular sphere UV.
  const theta = (lon + 180) * (Math.PI / 180);

  const x = -(radius * Math.sin(phi) * Math.cos(theta));
  const z = radius * Math.sin(phi) * Math.sin(theta);
  const y = radius * Math.cos(phi);

  return new THREE.Vector3(x, y, z);
}

