import json,sys,time
import torch
device=sys.argv[1]
duration=float(sys.argv[2])
if device=="cuda" and not torch.cuda.is_available():
    raise RuntimeError("CUDA unavailable")
torch.manual_seed(42)
torch.set_num_threads(4)
x=torch.randn(2048,2048,device=device)
y=torch.randn_like(x)
z=torch.empty_like(x)
def step():
    torch.mm(x,y,out=z)
def sync():
    if device=="cuda": torch.cuda.synchronize()
for _ in range(10): step()
sync()
start=time.perf_counter()
count=0
while time.perf_counter()-start<duration:
    for _ in range(10): step()
    sync()
    count+=10
elapsed=time.perf_counter()-start
print(json.dumps(dict(torch=torch.__version__,device=torch.cuda.get_device_name() if device=="cuda" else "cpu",count=count,elapsed=elapsed,throughput=count/elapsed,check=z[0,0].item())))
