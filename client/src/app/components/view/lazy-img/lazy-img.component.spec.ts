import { NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { CommonModule } from '@angular/common';
import { LazyImgComponent } from './lazy-img.component';

describe('Cover image completion', () => {
  it('ignores stale decode work after src changes or the cover is destroyed', async () => {
    await TestBed.configureTestingModule({
      declarations: [LazyImgComponent], imports: [CommonModule, MatProgressSpinnerModule],
    }).compileComponents();
    const fixture = TestBed.createComponent(LazyImgComponent);
    fixture.componentRef.setInput('src', '/first.png');
    fixture.detectChanges();
    const settled = vi.fn();
    fixture.componentInstance.settled.subscribe(settled);
    let finish!: () => void;
    const image = { decode: () => new Promise<void>(resolve => finish = resolve) } as HTMLImageElement;
    const oldLoad = fixture.componentInstance.onLoad(image);
    fixture.componentRef.setInput('src', '/second.png');
    fixture.detectChanges();
    finish(); await oldLoad;
    expect(settled).not.toHaveBeenCalled();
    expect(fixture.componentInstance.isLoading).toBe(true);
    const newLoad = fixture.componentInstance.onLoad(image);
    fixture.destroy();
    finish(); await newLoad;
    expect(settled).not.toHaveBeenCalled();
  });

  it('notifies Angular when native decoding completes outside its zone', async () => {
    const zone = new NgZone({ enableLongStackTrace: false });
    const component = new LazyImgComponent(zone);
    const deliveredInsideAngular: boolean[] = [];
    component.settled.subscribe(() => deliveredInsideAngular.push(NgZone.isInAngularZone()));
    await component.onLoad({ decode: () => Promise.resolve() } as HTMLImageElement);
    expect(deliveredInsideAngular).toEqual([true]);
  });

  it('settles once even if decode fails or duplicate load events arrive', async () => {
    const component = new LazyImgComponent(TestBed.inject(NgZone));
    const settled = vi.fn();
    component.settled.subscribe(settled);
    component.ngOnChanges();
    const image = { decode: () => Promise.reject(new Error('decode failed')) } as HTMLImageElement;
    await component.onLoad(image);
    await component.onLoad(image);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(component.isLoading).toBe(false);
  });
});
