import { deskSeat, type DeskDef } from '../shared/layout';
const DESK_LOOK_PITCH = -0.2;
export type ApproachPose = { at: { x: number; y: number; z: number }; facing: number; lookPitch: number; face: { x: number; y: number; z: number }; pitchFixed: boolean };
const standOff = (desk: DeskDef): number => (desk.beanbag ? 1.6 : 2.4);
export function deskApproach(desk: DeskDef): ApproachPose {
  const spot = deskSeat(desk, standOff(desk));
  const at = { x: spot.x, y: 0, z: spot.z };
  const face = { x: desk.x, y: 0.9, z: desk.z };
  return { at, facing: Math.atan2(face.x - at.x, face.z - at.z), lookPitch: DESK_LOOK_PITCH, face, pitchFixed: true };
}
