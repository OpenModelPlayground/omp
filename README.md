# omp
The Open Model Editor (Inkling 2 Mini based)

### Team Name
- Team 2

### Group Members
- Matthew Davis (mjd237@pitt.edu)
- Rafayel Amirkhanyan (rafayel.amirkhanyan@pitt.edu)
- Daniel Soleymani (das551@pitt.edu)

### Repository URL
[https://github.com/OpenModelPlayground/omp](https://github.com/OpenModelPlayground/omp)

---

### Architecture Diagram
![OMPArchitectureDiagram](./assets/omp_architecture_diagram.png)

### Component Descriptions
- Infra (handles all the AWS services and pipes them together via Terraform)
### Requests Flow

### Application

Open Model Playground (OMP) is a web-hosted SaaS neural tuning IDE for Inkling 2 Mini. OMP automatically allocates GPU credit-hours to enable users to run model edits and experiments without expensive local compute or renting GPUs.

Our tool allows complete beginners to apply edits in order to experiment with behavior and performance of Inkling 2 Mini. Our main demo is abliteration: the process of removing the refusal direction from the model - effectively uncensoring the model. It is a good showcase of how easily bad actors can develop dangerous and powerful AI models.

#### Probes


#### Four Different Types of Edits

- Directional edits allow you to remove, strengthen, or linking two different directions together

#### Benchmarks

#### Eval and Trial
