#!/usr/bin/env python3
"""Makes the half-float versions of the picture models (smooth slow motion and sharper pictures).

    pip install onnx onnxconverter-common
    scripts/half-models.py realesr-general-x4v3.onnx realesr-general-x4v3_fp16.onnx

Only the heavy picture layers (convolutions and what sits between them) go to half floats.
Everything that works out positions (grids, shapes, warping, resizing) stays in full floats, so
in-between frames put things in the same place. Inputs and outputs stay full floats.
The result is uploaded to the models-v1 release, with its size and SHA-256 in src/main/models.ts.
(RIFE converts too, giving the same pictures, but measured no quicker on an M4, so the app keeps it
in full floats.)
"""
import sys
import onnx
from onnxconverter_common import float16

HEAVY = {'Conv', 'ConvTranspose', 'LeakyRelu', 'PRelu', 'DepthToSpace', 'Sigmoid'}
GLUE = {'Add', 'Mul', 'Concat'}  # only when everything coming in is already half floats

src, dst = sys.argv[1], sys.argv[2]
m = onnx.load(src)
g = m.graph
fixed = {i.name for i in g.initializer} | {o for n in g.node if n.op_type == 'Constant' for o in n.output}
half_out, half_nodes = set(), set()
for n in g.node:  # (in order: an ONNX graph lists a node after what it uses)
    data = [i for i in n.input if i and i not in fixed]
    if n.op_type in HEAVY or (n.op_type in GLUE and data and all(i in half_out for i in data)):
        half_nodes.add(n.name)
        half_out.update(n.output)
block = [n.name for n in g.node if n.name not in half_nodes]
onnx.save(float16.convert_float_to_float16(m, keep_io_types=True, node_block_list=block), dst)
print(f'{dst}: {len(half_nodes)} of {len(g.node)} nodes in half floats')
