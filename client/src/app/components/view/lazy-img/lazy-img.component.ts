import { Component, NgZone, EventEmitter, Input, OnChanges, OnDestroy, Output, ChangeDetectionStrategy } from '@angular/core';

@Component({
    selector: 'app-lazy-img',
    templateUrl: './lazy-img.component.html',
    styleUrls: ['./lazy-img.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class LazyImgComponent implements OnChanges, OnDestroy {
  constructor(private readonly zone: NgZone) {}

  @Input() src = '';
  @Output() settled = new EventEmitter<void>();
  imageSrc = '';
  isLoading = true;
  private generation = 0;
  private destroyed = false;

  ngOnChanges() {
    this.generation++;
    this.isLoading = true;
    this.imageSrc = this.src || 'assets/book.png';
  }

  async onLoad(image: HTMLImageElement) {
    const generation = this.generation;
    // Wait for the displayed image to decode, not just its network request.
    try { await image.decode?.(); } catch { /* Decode failures must also settle loading. */ }
    if (!this.destroyed && generation === this.generation) {
      this.finish();
    }
  }

  onError() {
    if (this.imageSrc !== 'assets/book.png') {
      this.generation++;
      this.imageSrc = 'assets/book.png';
    } else {
      this.finish();
    }
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.generation++;
  }

  private finish() {
    if (!this.destroyed && this.isLoading) {
      // Native image.decode() promises may resume outside Angular.
      this.zone.run(() => {
        this.isLoading = false;
        this.settled.emit();
      });
    }
  }
}
