# Runs inside Blender (headless): merges a Mixamo character (FBX, with skin) and its animation FBX
# files (downloaded "Without Skin" on that same character) into one GLB with one animation per file.
# Textures go out with the file (without them Blender also drops the UVs); the Node side then
# replaces them with maps derived from the base colour.
#
#   Blender --background --factory-startup --python blender_character.py -- <character.fbx> <anim dir> <out.glb>

import os
import sys

import bpy

char_fbx, anim_dir, out_glb = sys.argv[sys.argv.index("--") + 1 :]

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=char_fbx)
arm = next(o for o in bpy.context.scene.objects if o.type == "ARMATURE")
# the character file may carry a pose action of its own: drop it, the clips below replace it
if arm.animation_data:
    arm.animation_data.action = None
arm.animation_data_create()

clips = []
for f in sorted(os.listdir(anim_dir)):
    if not f.lower().endswith(".fbx"):
        continue
    name = os.path.splitext(f)[0]
    before_objs = set(bpy.data.objects)
    before_acts = set(bpy.data.actions)
    bpy.ops.import_scene.fbx(filepath=os.path.join(anim_dir, f))
    new_objs = [o for o in bpy.data.objects if o not in before_objs]
    src = next(o for o in new_objs if o.type == "ARMATURE")
    act = src.animation_data.action
    act.name = name
    act.use_fake_user = True
    track = arm.animation_data.nla_tracks.new()
    track.name = name
    strip = track.strips.new(name, int(act.frame_range[0]), act)
    if hasattr(strip, "action_slot") and len(getattr(act, "slots", [])):
        strip.action_slot = act.slots[0]
    track.mute = True  # tracks are exported one by one; none plays over another
    for a in bpy.data.actions:
        if a not in before_acts and a is not act:
            bpy.data.actions.remove(a)
    for o in new_objs:
        bpy.data.objects.remove(o, do_unlink=True)
    clips.append((name, act.frame_range[:]))

bpy.ops.export_scene.gltf(
    filepath=out_glb,
    export_format="GLB",
    export_animations=True,
    export_animation_mode="NLA_TRACKS",
    export_texcoords=True,
    export_skins=True,
    export_morph=False,
    export_yup=True,
    export_force_sampling=True,
)
print("CLIPS", clips)
